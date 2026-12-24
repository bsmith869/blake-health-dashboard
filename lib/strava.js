import './quiet.js';
import { randomBytes } from 'node:crypto';
import { addDays, denverToday, round1 } from './nutrition.js';
import {
  getMeta,
  getStravaTokens,
  listStravaWorkouts,
  listWorkouts,
  saveStravaTokens,
  setMeta,
  upsertStravaWorkout,
  removePlaceholders,
} from './db.js';

// Strava sync. Tokens live in SQLite; STRAVA_REFRESH_TOKEN in the environment
// re-seeds them after a Render free-tier restart wipes the local database.
// Secrets are never logged or returned by any endpoint.

export const STRAVA_SCOPE = 'read,activity:read_all';
const DEFAULT_BASE = 'https://www.strava.com';
const SYNC_INTERVAL_MS = 10 * 60 * 1000;
const AUTO_SYNC_WAIT_MS = 4000;
const REQUEST_TIMEOUT_MS = 8000;
const STATE_TTL_MS = 15 * 60 * 1000;
const DETAIL_LOOKBACK_DAYS = 2;
const MAX_DETAIL_CALLS = 6;

const pendingStates = new Map();

function env(name) {
  const value = process.env[name];
  return value && String(value).trim() ? String(value).trim() : '';
}

function stravaBase() {
  return (env('STRAVA_BASE_URL') || DEFAULT_BASE).replace(/\/+$/, '');
}

export function stravaConfigured() {
  return Boolean(env('STRAVA_CLIENT_ID') && env('STRAVA_CLIENT_SECRET'));
}

function envRefreshToken() {
  return env('STRAVA_REFRESH_TOKEN');
}

export function publicOrigin(req) {
  const forwardedHost = String(req.get('x-forwarded-host') || '').split(',')[0].trim();
  const host = forwardedHost || req.get('host') || '';
  if (!host || /[\s/<>"'\\]/.test(host)) return null;
  const forwardedProto = String(req.get('x-forwarded-proto') || '').split(',')[0].trim().toLowerCase();
  let proto = forwardedProto === 'http' || forwardedProto === 'https' ? forwardedProto : req.protocol;
  if (proto !== 'https' && !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host)) proto = 'https';
  return proto + '://' + host;
}

export function redirectUri(req) {
  if (env('STRAVA_REDIRECT_URI')) return env('STRAVA_REDIRECT_URI');
  const origin = publicOrigin(req);
  return origin ? origin + '/api/strava/callback' : null;
}

function newState() {
  const now = Date.now();
  for (const [key, expires] of pendingStates) if (expires < now) pendingStates.delete(key);
  const state = randomBytes(16).toString('hex');
  pendingStates.set(state, now + STATE_TTL_MS);
  return state;
}

function takeState(state) {
  if (typeof state !== 'string' || !pendingStates.has(state)) return false;
  const expires = pendingStates.get(state);
  pendingStates.delete(state);
  return expires >= Date.now();
}

export function authorizeUrl(req) {
  const uri = redirectUri(req);
  if (!uri) return null;
  const params = new URLSearchParams({
    client_id: env('STRAVA_CLIENT_ID'),
    response_type: 'code',
    approval_prompt: 'auto',
    scope: STRAVA_SCOPE,
    redirect_uri: uri,
    state: newState(),
  });
  return stravaBase() + '/oauth/authorize?' + params.toString();
}

class StravaError extends Error {
  constructor(message, { status = 502, code = 'strava_error' } = {}) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function stravaFetch(url, options = {}) {
  try {
    return await fetch(url, { ...options, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  } catch (error) {
    throw new StravaError('Could not reach Strava', { code: 'network' });
  }
}

async function tokenRequest(fields) {
  const body = new URLSearchParams({
    client_id: env('STRAVA_CLIENT_ID'),
    client_secret: env('STRAVA_CLIENT_SECRET'),
    ...fields,
  });
  const response = await stravaFetch(stravaBase() + '/oauth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: body.toString(),
  });
  let data = null;
  try { data = await response.json(); } catch { data = null; }
  if (!response.ok || !data || !data.access_token) {
    throw new StravaError('Strava rejected the token request', {
      status: 502,
      code: response.status === 400 || response.status === 401 ? 'token_rejected' : 'token_failed',
    });
  }
  return data;
}

function athleteName(athlete) {
  if (!athlete || typeof athlete !== 'object') return null;
  const name = [athlete.firstname, athlete.lastname].filter(Boolean).join(' ').trim();
  return name || athlete.username || null;
}

async function storeTokenResponse(db, data, previous = null) {
  await saveStravaTokens(db, {
    accessToken: data.access_token,
    refreshToken: data.refresh_token || (previous && previous.refreshToken) || null,
    expiresAt: Number(data.expires_at) || Math.floor(Date.now() / 1000) + Number(data.expires_in || 21600),
    athleteId: data.athlete && data.athlete.id != null ? Number(data.athlete.id) : previous ? previous.athleteId : null,
    athleteName: athleteName(data.athlete) || (previous ? previous.athleteName : null),
  });
  return getStravaTokens(db);
}

// A stored row wins. Otherwise fall back to STRAVA_REFRESH_TOKEN unless Blake
// explicitly disconnected since the last restart.
async function currentTokens(db) {
  const row = await getStravaTokens(db);
  if (row && row.refreshToken) return row;
  const seed = envRefreshToken();
  if (seed && (await getMeta(db, 'strava_disconnected')) !== '1') {
    return { accessToken: null, refreshToken: seed, expiresAt: 0, athleteId: null, athleteName: null, fromEnv: true };
  }
  return null;
}

export async function stravaConnected(db) {
  return Boolean(await currentTokens(db));
}

async function accessTokenFor(db, { force = false } = {}) {
  const tokens = await currentTokens(db);
  if (!tokens) throw new StravaError('Strava is not connected', { status: 409, code: 'not_connected' });
  const now = Math.floor(Date.now() / 1000);
  if (!force && tokens.accessToken && Number(tokens.expiresAt) > now + 120) return tokens.accessToken;
  const data = await tokenRequest({ grant_type: 'refresh_token', refresh_token: tokens.refreshToken });
  const saved = await storeTokenResponse(db, data, tokens.fromEnv ? null : tokens);
  return saved.accessToken;
}

async function apiGet(db, path) {
  let token = await accessTokenFor(db);
  let response = await stravaFetch(stravaBase() + '/api/v3' + path, {
    headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' },
  });
  if (response.status === 401) {
    token = await accessTokenFor(db, { force: true });
    response = await stravaFetch(stravaBase() + '/api/v3' + path, {
      headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' },
    });
  }
  if (response.status === 429) throw new StravaError('Strava rate limit reached', { code: 'rate_limited' });
  if (!response.ok) throw new StravaError('Strava request failed (' + response.status + ')');
  return response.json();
}

export async function exchangeCode(db, code, grantedScope) {
  if (grantedScope != null && !String(grantedScope).split(/[,\s]+/).includes('activity:read_all')
    && !String(grantedScope).split(/[,\s]+/).includes('activity:read')) {
    throw new StravaError('Activity access was not granted', { code: 'scope' });
  }
  const data = await tokenRequest({ grant_type: 'authorization_code', code: String(code) });
  await storeTokenResponse(db, data);
  await setMeta(db, 'strava_disconnected', '0');
  await setMeta(db, 'strava_last_attempt_at', '');
}

export { takeState as consumeState };

function activityDate(activity) {
  const local = activity.start_date_local || activity.start_date || '';
  const date = String(local).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null;
}

function normalizeActivity(activity, detail = null) {
  const source = detail || activity;
  const date = activityDate(activity);
  if (!activity.id || !date) return null;
  const calories = source.calories != null ? round1(source.calories)
    : activity.calories != null ? round1(activity.calories) : null;
  const kj = source.kilojoules != null ? round1(source.kilojoules)
    : activity.kilojoules != null ? round1(activity.kilojoules) : null;
  const seconds = Number(source.moving_time ?? activity.moving_time ?? source.elapsed_time ?? activity.elapsed_time);
  const distance = Number(source.distance ?? activity.distance);
  return {
    stravaId: Number(activity.id),
    date,
    name: String(activity.name || 'Workout').slice(0, 140),
    sportType: String(activity.sport_type || activity.type || 'Workout').slice(0, 40),
    startTime: activity.start_date_local || activity.start_date || null,
    durationMin: Number.isFinite(seconds) ? round1(seconds / 60) : null,
    calories,
    kilojoules: kj,
    distanceM: Number.isFinite(distance) ? round1(distance) : null,
    avgHr: source.average_heartrate != null ? round1(source.average_heartrate) : null,
  };
}

let inflight = null;

async function runSync(db) {
  if (!stravaConfigured()) throw new StravaError('Strava is not configured', { status: 409, code: 'unconfigured' });
  await setMeta(db, 'strava_last_attempt_at', new Date().toISOString());
  const activities = await apiGet(db, '/athlete/activities?per_page=30');
  if (!Array.isArray(activities)) throw new StravaError('Unexpected Strava response');
  const today = denverToday();
  const lookback = addDays(today, -DETAIL_LOOKBACK_DAYS);
  let detailCalls = 0;
  let saved = 0;
  const syncedDates = new Set();
  for (const activity of activities) {
    let row = normalizeActivity(activity);
    if (!row) continue;
    // Recent activities without calories: pull the detail, which carries calories.
    if (row.calories == null && row.date >= lookback && row.date <= today && detailCalls < MAX_DETAIL_CALLS) {
      detailCalls += 1;
      try {
        const detail = await apiGet(db, '/activities/' + row.stravaId);
        row = normalizeActivity(activity, detail) || row;
      } catch (error) {
        if (error.code === 'rate_limited') break;
      }
    }
    // Cycling power output in kJ is numerically about the same as kcal burned.
    if (row.calories == null && row.kilojoules != null) row.calories = row.kilojoules;
    await upsertStravaWorkout(db, row);
    syncedDates.add(row.date);
    saved += 1;
  }
  for (const date of syncedDates) await removePlaceholders(db, date);
  const finishedAt = new Date().toISOString();
  await setMeta(db, 'strava_last_synced_at', finishedAt);
  await setMeta(db, 'strava_last_error', '');
  return { ok: true, synced: saved, lastSyncedAt: finishedAt };
}

export function syncStrava(db) {
  if (inflight) return inflight;
  inflight = runSync(db)
    .catch(async (error) => {
      await setMeta(db, 'strava_last_error', error.code || 'strava_error');
      throw error;
    })
    .finally(() => { inflight = null; });
  return inflight;
}

// Called on dashboard/widget reads. Never throws and never waits more than ~4s.
export async function maybeAutoSync(db) {
  try {
    if (!stravaConfigured() || !(await stravaConnected(db))) return;
    const last = (await getMeta(db, 'strava_last_attempt_at')) || (await getMeta(db, 'strava_last_synced_at'));
    const lastMs = last ? Date.parse(last) : NaN;
    if (!inflight && Number.isFinite(lastMs) && Date.now() - lastMs < SYNC_INTERVAL_MS) return;
    const promise = syncStrava(db).catch((error) => {
      console.warn('Strava auto-sync skipped:', error.code || error.message);
    });
    let timer;
    await Promise.race([promise, new Promise((resolve) => { timer = setTimeout(resolve, AUTO_SYNC_WAIT_MS); })]);
    clearTimeout(timer);
  } catch (error) {
    console.warn('Strava auto-sync error:', error.message);
  }
}

function isPlaceholder(workout) {
  return /^Placeholder\b/i.test(String(workout.notes || ''));
}

export async function todayWorkoutSummary(db, today) {
  const items = (await listWorkouts(db, today)).filter((workout) => !isPlaceholder(workout)).map((workout) => ({
    id: workout.id,
    name: workout.name,
    source: workout.source,
    sportType: workout.sportType || null,
    calories: workout.calories,
    durationMin: workout.durationMin,
    outputKj: workout.outputKj,
    stravaId: workout.stravaId || null,
  }));
  const sum = (key) => round1(items.reduce((total, item) => total + (Number(item[key]) || 0), 0));
  return { count: items.length, activeCalories: sum('calories'), minutes: sum('durationMin'), items };
}

export async function stravaStatus(db) {
  const today = denverToday();
  const tokens = await getStravaTokens(db);
  const recent = await listStravaWorkouts(db, 12);
  return {
    configured: stravaConfigured(),
    connected: await stravaConnected(db),
    athleteName: tokens ? tokens.athleteName : null,
    lastSyncedAt: (await getMeta(db, 'strava_last_synced_at')) || null,
    hasEnvRefreshToken: Boolean(envRefreshToken()),
    lastError: (await getMeta(db, 'strava_last_error')) || null,
    todayWorkouts: recent.filter((row) => row.date === today),
    recentWorkouts: recent,
    today: await todayWorkoutSummary(db, today),
  };
}

export function stravaErrorInfo(error) {
  return { status: error.status || 502, code: error.code || 'strava_error', message: error.message };
}
