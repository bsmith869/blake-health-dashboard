import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { createApp } from '../lib/app.js';
import { denverToday, addDays } from '../lib/nutrition.js';

const tempDir = mkdtempSync(path.join(tmpdir(), 'blake-strava-'));
const today = denverToday();
const savedEnv = {};
const ENV_KEYS = ['STRAVA_CLIENT_ID', 'STRAVA_CLIENT_SECRET', 'STRAVA_REFRESH_TOKEN', 'STRAVA_BASE_URL', 'STRAVA_REDIRECT_URI'];

const calls = [];
const mock = http.createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => { body += chunk; });
  req.on('end', () => {
    calls.push(req.method + ' ' + req.url);
    const json = (status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    if (req.url === '/oauth/token') {
      const params = new URLSearchParams(body);
      if (params.get('client_secret') !== 'test-secret') return json(401, {});
      const expires = Math.floor(Date.now() / 1000) + 21600;
      if (params.get('grant_type') === 'authorization_code' && params.get('code') === 'good-code') {
        return json(200, {
          access_token: 'access-1', refresh_token: 'refresh-1', expires_at: expires,
          athlete: { id: 7, firstname: 'Blake', lastname: 'S' },
        });
      }
      if (params.get('grant_type') === 'refresh_token' && ['refresh-1', 'refresh-env'].includes(params.get('refresh_token'))) {
        return json(200, { access_token: 'access-2', refresh_token: 'refresh-2', expires_at: expires });
      }
      return json(400, {});
    }
    if (!/^Bearer access-/.test(String(req.headers.authorization || ''))) return json(401, {});
    if (req.url.startsWith('/api/v3/athlete/activities')) {
      return json(200, [
        { id: 501, name: 'Morning Peloton ride', sport_type: 'Ride', start_date_local: today + 'T06:15:00Z', moving_time: 2700, kilojoules: 402 },
        { id: 502, name: 'Strength', sport_type: 'WeightTraining', start_date_local: today + 'T17:00:00Z', moving_time: 1500 },
        { id: 503, name: 'Evening run', sport_type: 'Run', start_date_local: addDays(today, -3) + 'T18:00:00Z', moving_time: 1800, calories: 320 },
      ]);
    }
    if (req.url === '/api/v3/activities/502') return json(200, { id: 502, calories: 176 });
    if (req.url.startsWith('/api/v3/activities/')) return json(200, {});
    return json(404, {});
  });
});

async function startApp(name) {
  const app = await createApp({ dbPath: path.join(tempDir, name + '.db') });
  const server = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  const request = async (urlPath, options = {}) => {
    const response = await fetch(base + urlPath, { redirect: 'manual', ...options });
    const text = await response.text();
    let body = null;
    try { body = JSON.parse(text); } catch { body = text; }
    return { response, body, text };
  };
  return {
    base,
    request,
    close: async () => {
      await new Promise((resolve) => server.close(resolve));
      await app.locals.close();
    },
  };
}

before(async () => {
  for (const key of ENV_KEYS) { savedEnv[key] = process.env[key]; delete process.env[key]; }
  await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve));
  process.env.STRAVA_BASE_URL = 'http://127.0.0.1:' + mock.address().port;
});

after(async () => {
  await new Promise((resolve) => mock.close(resolve));
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  rmSync(tempDir, { recursive: true, force: true });
});

test('strava status and connect are safe when unconfigured', async () => {
  const app = await startApp('unconfigured');
  try {
    const status = await app.request('/api/strava/status');
    assert.equal(status.response.status, 200);
    assert.equal(status.body.configured, false);
    assert.equal(status.body.connected, false);
    assert.equal(status.body.athleteName, null);
    assert.equal(status.body.lastSyncedAt, null);
    assert.equal(status.body.hasEnvRefreshToken, false);
    assert.deepEqual(status.body.todayWorkouts, []);
    assert.deepEqual(status.body.recentWorkouts, []);

    const connect = await app.request('/api/strava/connect');
    assert.equal(connect.response.status, 302);
    assert.equal(connect.response.headers.get('location'), '/?strava=unconfigured');

    const sync = await app.request('/api/strava/sync', { method: 'POST' });
    assert.equal(sync.response.status, 409);
    assert.equal(sync.body.code, 'unconfigured');

    const widget = await app.request('/api/widget');
    assert.equal(widget.response.status, 200);
    assert.equal(widget.body.calories.target, 2150);
    assert.ok(widget.body.macros.protein);
    assert.ok(widget.body.weight);
    assert.deepEqual(widget.body.workouts, { count: 0, activeCalories: 0, minutes: 0, items: [] });
  } finally {
    await app.close();
  }
});

test('strava oauth, sync, workout upsert, widget summary, and disconnect', async () => {
  process.env.STRAVA_CLIENT_ID = '4242';
  process.env.STRAVA_CLIENT_SECRET = 'test-secret';
  const app = await startApp('oauth');
  try {
    const before = await app.request('/api/strava/status');
    assert.equal(before.body.configured, true);
    assert.equal(before.body.connected, false);

    const connect = await app.request('/api/strava/connect', {
      headers: { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'blake-health-dashboard.onrender.com' },
    });
    assert.equal(connect.response.status, 302);
    const location = new URL(connect.response.headers.get('location'));
    assert.equal(location.pathname, '/oauth/authorize');
    assert.equal(location.searchParams.get('client_id'), '4242');
    assert.equal(location.searchParams.get('response_type'), 'code');
    assert.equal(location.searchParams.get('approval_prompt'), 'auto');
    assert.equal(location.searchParams.get('scope'), 'read,activity:read_all');
    assert.equal(location.searchParams.get('redirect_uri'), 'https://blake-health-dashboard.onrender.com/api/strava/callback');
    const state = location.searchParams.get('state');
    assert.ok(state);

    const badState = await app.request('/api/strava/callback?code=good-code&state=nope');
    assert.equal(badState.response.headers.get('location'), '/?strava=error');

    const callback = await app.request('/api/strava/callback?code=good-code&scope=read,activity:read_all&state=' + state);
    assert.equal(callback.response.status, 302);
    assert.equal(callback.response.headers.get('location'), '/?strava=connected');

    const status = await app.request('/api/strava/status');
    assert.equal(status.body.connected, true);
    assert.equal(status.body.athleteName, 'Blake S');
    assert.equal(typeof status.body.lastSyncedAt, 'string');
    assert.equal(status.body.todayWorkouts.length, 2);
    assert.equal(status.body.recentWorkouts.length, 3);
    assert.equal(JSON.stringify(status.body).includes('refresh-'), false);
    assert.equal(JSON.stringify(status.body).includes('access-'), false);

    const day = await app.request('/api/day/today');
    const names = day.body.workouts.map((workout) => workout.name);
    assert.deepEqual(names, ['Morning Peloton ride', 'Strength']);
    assert.equal(day.body.workouts.some((workout) => /Placeholder/.test(workout.notes || '')), false);
    const ride = day.body.workouts[0];
    assert.equal(ride.source, 'strava');
    assert.equal(ride.stravaId, 501);
    assert.equal(ride.calories, 402);
    assert.equal(ride.outputKj, 402);
    assert.equal(ride.durationMin, 45);
    assert.equal(day.body.workouts[1].calories, 176);

    const widget = await app.request('/api/widget');
    assert.equal(widget.body.workouts.count, 2);
    assert.equal(widget.body.workouts.activeCalories, 578);
    assert.equal(widget.body.workouts.minutes, 70);
    assert.equal(widget.body.workouts.items.length, 2);
    assert.equal(widget.body.name, 'Blake');

    const script = await app.request('/api/scriptable.js');
    assert.match(script.text, /WORKOUT/);
    assert.match(script.text, /workoutPhrase/);

    // Syncing again upserts instead of duplicating.
    const sync = await app.request('/api/strava/sync', { method: 'POST' });
    assert.equal(sync.response.status, 200);
    assert.equal(sync.body.synced, 3);
    const again = await app.request('/api/day/today');
    assert.equal(again.body.workouts.length, 2);
    const old = await app.request('/api/day/' + addDays(today, -3));
    assert.equal(old.body.workouts.length, 1);
    assert.equal(old.body.workouts[0].name, 'Evening run');

    const disconnect = await app.request('/api/strava/disconnect', { method: 'POST' });
    assert.equal(disconnect.response.status, 200);
    assert.equal(disconnect.body.connected, false);
    const syncAfter = await app.request('/api/strava/sync', { method: 'POST' });
    assert.equal(syncAfter.response.status, 409);
  } finally {
    delete process.env.STRAVA_CLIENT_ID;
    delete process.env.STRAVA_CLIENT_SECRET;
    await app.close();
  }
});

test('STRAVA_REFRESH_TOKEN reconnects after the database is reset, and auto-sync is throttled', async () => {
  process.env.STRAVA_CLIENT_ID = '4242';
  process.env.STRAVA_CLIENT_SECRET = 'test-secret';
  process.env.STRAVA_REFRESH_TOKEN = 'refresh-env';
  const app = await startApp('bootstrap');
  try {
    const widget = await app.request('/api/widget');
    assert.equal(widget.body.workouts.count, 2);
    const status = await app.request('/api/strava/status');
    assert.equal(status.body.connected, true);
    assert.equal(status.body.hasEnvRefreshToken, true);
    const activityCalls = calls.filter((call) => call.includes('/athlete/activities')).length;
    await app.request('/api/widget');
    await app.request('/api/day/today');
    assert.equal(calls.filter((call) => call.includes('/athlete/activities')).length, activityCalls);
  } finally {
    delete process.env.STRAVA_CLIENT_ID;
    delete process.env.STRAVA_CLIENT_SECRET;
    delete process.env.STRAVA_REFRESH_TOKEN;
    await app.close();
  }
});
