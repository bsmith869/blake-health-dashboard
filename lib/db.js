import './quiet.js';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import pg from 'pg';
import {
  DISPLAY_NAME,
  goalSnapshot,
  targetsPayload,
  totalsOf,
  widgetPayload,
} from './nutrition.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const defaultDbPath = join(root, 'data', 'nutrition.db');


// Storage drivers. SQLite (local file, default / tests) or PostgreSQL when DATABASE_URL is set.
// Both expose the same async interface: all(sql, params), get(sql, params), run(sql, params), exec(sql), close().
// SQL is written with '?' placeholders; the Postgres driver rewrites them to $1, $2, ...

function sqliteDriver(raw) {
  return {
    kind: 'sqlite',
    raw,
    async all(sql, params = []) { return raw.prepare(sql).all(...params); },
    async get(sql, params = []) { return raw.prepare(sql).get(...params); },
    async run(sql, params = []) {
      const result = raw.prepare(sql).run(...params);
      return { changes: Number(result.changes), lastInsertRowid: result.lastInsertRowid == null ? null : result.lastInsertRowid };
    },
    async exec(sql) { raw.exec(sql); },
    async close() { raw.close(); },
  };
}

export function toPgPlaceholders(sql) {
  let i = 0;
  return sql.replace(/\?/g, () => '$' + (++i));
}

function pgSsl(url) {
  const mode = process.env.PGSSLMODE || process.env.DATABASE_SSL || '';
  if (/^(disable|false|off)$/i.test(mode)) return false;
  let host = '';
  try { host = new URL(url).hostname; } catch { host = ''; }
  // Render internal URLs use a bare hostname (e.g. dpg-xxxx-a) and do not need SSL.
  if (!mode && (host === 'localhost' || host === '127.0.0.1' || host === '::1' || !host.includes('.'))) return false;
  return { rejectUnauthorized: false };
}

function pgDriver(url) {
  pg.types.setTypeParser(20, (v) => Number(v)); // int8
  pg.types.setTypeParser(1700, (v) => Number(v)); // numeric
  const pool = new pg.Pool({
    connectionString: url,
    ssl: pgSsl(url),
    max: 5,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 15000,
  });
  pool.on('error', (error) => console.error('Postgres pool error:', error.message));
  return {
    kind: 'postgres',
    pool,
    async all(sql, params = []) { return (await pool.query(toPgPlaceholders(sql), params)).rows; },
    async get(sql, params = []) { return (await pool.query(toPgPlaceholders(sql), params)).rows[0]; },
    async run(sql, params = []) {
      const result = await pool.query(toPgPlaceholders(sql), params);
      const id = result.rows && result.rows[0] && result.rows[0].id != null ? Number(result.rows[0].id) : null;
      return { changes: result.rowCount ?? 0, lastInsertRowid: id };
    },
    async exec(sql) { await pool.query(sql); },
    async close() { await pool.end(); },
  };
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS meals (
  id __SERIAL__,
  date TEXT NOT NULL,
  meal_type TEXT NOT NULL,
  name TEXT NOT NULL,
  calories REAL NOT NULL,
  protein REAL NOT NULL,
  carbs REAL NOT NULL,
  fat REAL NOT NULL,
  fiber REAL NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS weights (
  id __SERIAL__,
  date TEXT NOT NULL UNIQUE,
  lbs REAL NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS workouts (
  id __SERIAL__,
  date TEXT NOT NULL,
  name TEXT NOT NULL,
  source TEXT NOT NULL,
  calories REAL,
  duration_min REAL,
  output_kj REAL,
  notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS strava_tokens (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  access_token TEXT,
  refresh_token TEXT,
  expires_at INTEGER,
  athlete_id INTEGER,
  athlete_name TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS meals_date ON meals(date, created_at, id);
CREATE INDEX IF NOT EXISTS workouts_date ON workouts(date, created_at, id);
CREATE INDEX IF NOT EXISTS weights_date ON weights(date);
`;

const SEED_MEALS = [
  ['2026-12-21T15:00:00.000Z', 'Breakfast', 'Chick-fil-A Egg White Grill (no cheese)', 250, 24, 28, 3.5, 1],
  ['2026-12-21T15:10:00.000Z', 'Breakfast', 'Chick-fil-A Hash Browns', 270, 3, 23, 18, 3],
  ['2026-12-21T19:30:00.000Z', 'Lunch', 'Snarf\'s 7" Turkey & Swiss (no mustard, with mayo & veggies)', 580, 32, 58, 24, 4],
  ['2026-12-21T22:00:00.000Z', 'Snack', 'Doritos snack bag (1 oz)', 150, 2, 18, 8, 1],
];

async function ensureWorkoutColumns(db) {
  const columns = new Set((await db.all(`PRAGMA table_info(workouts)`)).map((col) => col.name));
  if (!columns.has('strava_id')) await db.exec('ALTER TABLE workouts ADD COLUMN strava_id INTEGER');
  if (!columns.has('sport_type')) await db.exec('ALTER TABLE workouts ADD COLUMN sport_type TEXT');
  if (!columns.has('start_time')) await db.exec('ALTER TABLE workouts ADD COLUMN start_time TEXT');
  await db.exec('CREATE UNIQUE INDEX IF NOT EXISTS workouts_strava_id ON workouts(strava_id)');
}

export async function usesPostgres() {
  return Boolean(process.env.DATABASE_URL && process.env.DATABASE_URL.trim());
}

// Opens PostgreSQL when DATABASE_URL is set (and no explicit SQLite path is given), otherwise SQLite.
export async function openDatabase(dbPath) {
  if (dbPath == null && usesPostgres()) return openPostgres(process.env.DATABASE_URL.trim());
  return openSqlite(dbPath || process.env.DB_PATH || defaultDbPath);
}

async function openSqlite(dbPath) {
  mkdirSync(dirname(dbPath), { recursive: true });
  const raw = new DatabaseSync(dbPath);
  raw.exec('PRAGMA journal_mode = WAL');
  raw.exec('PRAGMA busy_timeout = 3000');
  raw.exec('PRAGMA foreign_keys = ON');
  const db = sqliteDriver(raw);
  await db.exec(SCHEMA.replaceAll('__SERIAL__', 'INTEGER PRIMARY KEY AUTOINCREMENT'));
  await ensureWorkoutColumns(db);
  await seedIfEmpty(db);
  return db;
}

const PG_WORKOUT_COLUMNS = `
ALTER TABLE workouts ADD COLUMN IF NOT EXISTS strava_id BIGINT;
ALTER TABLE workouts ADD COLUMN IF NOT EXISTS sport_type TEXT;
ALTER TABLE workouts ADD COLUMN IF NOT EXISTS start_time TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS workouts_strava_id ON workouts(strava_id);
`;

export async function openPostgres(url) {
  const db = pgDriver(url);
  await db.exec(SCHEMA.replaceAll('__SERIAL__', 'INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY'));
  await db.exec(PG_WORKOUT_COLUMNS);
  await seedIfEmpty(db);
  console.log('Storage: PostgreSQL');
  return db;
}

async function seedIfEmpty(db) {
  const existing = await db.get(`SELECT value FROM meta WHERE key = 'seeded'`);
  if (existing) return;
  const now = '2026-12-21T15:00:00.000Z';
  try {
    const insertMeal = `
      INSERT INTO meals (date, meal_type, name, calories, protein, carbs, fat, fiber, created_at, updated_at)
      VALUES ('2026-12-21', ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `;
    for (const [createdAt, mealType, name, calories, protein, carbs, fat, fiber] of SEED_MEALS) {
      await db.run(insertMeal, [mealType, name, calories, protein, carbs, fat, fiber, createdAt, createdAt]);
    }
    await db.run(`
      INSERT INTO weights (date, lbs, created_at, updated_at)
      VALUES ('2026-12-21', 178, ?, ?)
    `, [now, now]);
    await db.run(`
      INSERT INTO workouts (date, name, source, calories, duration_min, output_kj, notes, created_at, updated_at)
      VALUES ('2026-12-21', 'Morning Peloton ride', 'peloton', NULL, NULL, NULL, ?, ?, ?)
    `, [
      'Placeholder - edit with Strava calories, duration, and output.',
      '2026-12-21T14:30:00.000Z',
      '2026-12-21T14:30:00.000Z',
    ]);
    await db.run(`INSERT INTO meta (key, value) VALUES ('seeded', '1')`);
    await db.run(`INSERT INTO meta (key, value) VALUES ('updated_at', ?)`, [now]);
    await db.run(`INSERT INTO meta (key, value) VALUES ('display_name', ?)`, [DISPLAY_NAME]);
  } catch (error) {
    throw error;
  }
}

async function touch(db, iso = new Date().toISOString()) {
  await db.run(`
    INSERT INTO meta (key, value) VALUES ('updated_at', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `, [iso]);
  return iso;
}

export async function updatedAt(db) {
  const row = await db.get(`SELECT value FROM meta WHERE key = 'updated_at'`);
  return row ? row.value : new Date().toISOString();
}

function mapMeal(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    date: row.date,
    mealType: row.meal_type,
    name: row.name,
    calories: row.calories,
    protein: row.protein,
    carbs: row.carbs,
    fat: row.fat,
    fiber: row.fiber,
  };
}

function mapWorkout(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    date: row.date,
    name: row.name,
    source: row.source,
    calories: row.calories,
    durationMin: row.duration_min,
    outputKj: row.output_kj,
    notes: row.notes,
    sportType: row.sport_type ?? null,
    stravaId: row.strava_id == null ? null : Number(row.strava_id),
    startTime: row.start_time ?? null,
    synced: row.strava_id != null,
  };
}

function isPlaceholder(row) {
  return /^Placeholder\b/i.test(String(row.notes || ''));
}

function byStart(a, b) {
  const left = a.startTime || '';
  const right = b.startTime || '';
  if (a.synced && b.synced && left !== right) return left < right ? -1 : 1;
  if (!a.synced && b.synced) return -1;
  if (a.synced && !b.synced) return 1;
  return 0;
}

export async function listMeals(db, date) {
  return (await db.all(`
    SELECT * FROM meals WHERE date = ? ORDER BY created_at ASC, id ASC
  `, [date])).map(mapMeal);
}

// Diary workouts for a date, including Strava-synced rows stored in the same table.
export async function listWorkouts(db, date) {
  const rows = await db.all(`
    SELECT * FROM workouts WHERE date = ? ORDER BY created_at ASC, id ASC
  `, [date]);
  const hasSynced = rows.some((row) => row.strava_id != null);
  return rows
    .filter((row) => !(hasSynced && isPlaceholder(row)))
    .map(mapWorkout)
    .sort(byStart);
}

export async function listStravaWorkouts(db, limit = 12) {
  return (await db.all(`
    SELECT * FROM workouts WHERE strava_id IS NOT NULL
    ORDER BY date DESC, start_time DESC, strava_id DESC LIMIT ?
  `, [limit])).map(mapWorkout);
}

export async function upsertStravaWorkout(db, row) {
  const now = new Date().toISOString();
  await db.run(`
    INSERT INTO workouts
      (date, name, source, calories, duration_min, output_kj, notes, created_at, updated_at,
       strava_id, sport_type, start_time)
    VALUES (?, ?, 'strava', ?, ?, ?, NULL, ?, ?, ?, ?, ?)
    ON CONFLICT(strava_id) DO UPDATE SET
      date = excluded.date,
      name = excluded.name,
      source = 'strava',
      calories = COALESCE(excluded.calories, workouts.calories),
      duration_min = excluded.duration_min,
      output_kj = COALESCE(excluded.output_kj, workouts.output_kj),
      sport_type = excluded.sport_type,
      start_time = excluded.start_time,
      updated_at = excluded.updated_at
  `, [row.date, row.name, row.calories, row.durationMin, row.kilojoules, now, now,
    row.stravaId, row.sportType, row.startTime,]);
}

export async function removePlaceholders(db, date) {
  const rows = await db.all(`SELECT id, notes FROM workouts WHERE date = ? AND strava_id IS NULL`, [date]);
  const ids = rows.filter(isPlaceholder).map((row) => Number(row.id));
  for (const id of ids) await db.run(`DELETE FROM workouts WHERE id = ?`, [id]);
  return ids.length;
}

export async function getMeta(db, key) {
  const row = await db.get(`SELECT value FROM meta WHERE key = ?`, [key]);
  return row ? row.value : null;
}

export async function setMeta(db, key, value) {
  await db.run(`
    INSERT INTO meta (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `, [key, String(value ?? '')]);
}

export async function getStravaTokens(db) {
  const row = await db.get(`SELECT * FROM strava_tokens WHERE id = 1`);
  if (!row) return null;
  return {
    accessToken: row.access_token,
    refreshToken: row.refresh_token,
    expiresAt: row.expires_at == null ? 0 : Number(row.expires_at),
    athleteId: row.athlete_id == null ? null : Number(row.athlete_id),
    athleteName: row.athlete_name,
  };
}

export async function saveStravaTokens(db, tokens) {
  await db.run(`
    INSERT INTO strava_tokens (id, access_token, refresh_token, expires_at, athlete_id, athlete_name, updated_at)
    VALUES (1, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      access_token = excluded.access_token,
      refresh_token = excluded.refresh_token,
      expires_at = excluded.expires_at,
      athlete_id = COALESCE(excluded.athlete_id, strava_tokens.athlete_id),
      athlete_name = COALESCE(excluded.athlete_name, strava_tokens.athlete_name),
      updated_at = excluded.updated_at
  `, [tokens.accessToken ?? null,
    tokens.refreshToken ?? null,
    tokens.expiresAt ?? null,
    tokens.athleteId ?? null,
    tokens.athleteName ?? null,
    new Date().toISOString(),]);
}

export async function clearStravaTokens(db) {
  await db.run(`DELETE FROM strava_tokens`);
  await setMeta(db, 'strava_disconnected', '1');
}

export async function listWeights(db) {
  return (await db.all(`SELECT date, lbs FROM weights ORDER BY date ASC`)).map((row) => ({
    date: row.date,
    lbs: row.lbs,
  }));
}

export async function weightOn(db, date) {
  const row = await db.get(`SELECT date, lbs FROM weights WHERE date = ?`, [date]);
  return row ? { date: row.date, lbs: row.lbs } : null;
}

export async function getMeal(db, id) {
  return mapMeal(await db.get(`SELECT * FROM meals WHERE id = ?`, [id]));
}

export async function getWorkout(db, id) {
  return mapWorkout(await db.get(`SELECT * FROM workouts WHERE id = ?`, [id]));
}

export async function createMeal(db, fields) {
  const now = new Date().toISOString();
  const result = await db.run(`
    INSERT INTO meals (date, meal_type, name, calories, protein, carbs, fat, fiber, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    RETURNING id
  `, [fields.date,
    fields.mealType,
    fields.name,
    fields.calories,
    fields.protein,
    fields.carbs,
    fields.fat,
    fields.fiber,
    now,
    now,]);
  await touch(db, now);
  return getMeal(db, result.lastInsertRowid);
}

export async function updateMeal(db, id, fields) {
  const now = new Date().toISOString();
  const result = await db.run(`
    UPDATE meals
    SET date = ?, meal_type = ?, name = ?, calories = ?, protein = ?, carbs = ?, fat = ?, fiber = ?, updated_at = ?
    WHERE id = ?
  `, [fields.date,
    fields.mealType,
    fields.name,
    fields.calories,
    fields.protein,
    fields.carbs,
    fields.fat,
    fields.fiber,
    now,
    id,]);
  if (!result.changes) return null;
  await touch(db, now);
  return getMeal(db, id);
}

export async function deleteMeal(db, id) {
  const result = await db.run(`DELETE FROM meals WHERE id = ?`, [id]);
  if (!result.changes) return false;
  await touch(db);
  return true;
}

export async function upsertWeight(db, date, lbs) {
  const now = new Date().toISOString();
  await db.run(`
    INSERT INTO weights (date, lbs, created_at, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(date) DO UPDATE SET lbs = excluded.lbs, updated_at = excluded.updated_at
  `, [date, lbs, now, now]);
  await touch(db, now);
  return weightOn(db, date);
}

export async function createWorkout(db, fields) {
  const now = new Date().toISOString();
  const result = await db.run(`
    INSERT INTO workouts (date, name, source, calories, duration_min, output_kj, notes, sport_type, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    RETURNING id
  `, [fields.date,
    fields.name,
    fields.source,
    fields.calories,
    fields.durationMin,
    fields.outputKj,
    fields.notes,
    fields.sportType ?? null,
    now,
    now,]);
  await touch(db, now);
  return getWorkout(db, result.lastInsertRowid);
}

export async function updateWorkout(db, id, fields) {
  const now = new Date().toISOString();
  const result = await db.run(`
    UPDATE workouts
    SET date = ?, name = ?, source = ?, calories = ?, duration_min = ?, output_kj = ?, notes = ?, updated_at = ?
    WHERE id = ?
  `, [fields.date,
    fields.name,
    fields.source,
    fields.calories,
    fields.durationMin,
    fields.outputKj,
    fields.notes,
    now,
    id,]);
  if (!result.changes) return null;
  await touch(db, now);
  return getWorkout(db, id);
}

export async function deleteWorkout(db, id) {
  const result = await db.run(`DELETE FROM workouts WHERE id = ?`, [id]);
  if (!result.changes) return false;
  await touch(db);
  return true;
}

export async function dayPayload(db, date, today) {
  const meals = await listMeals(db, date);
  const history = await listWeights(db);
  return {
    displayName: DISPLAY_NAME,
    date,
    today,
    timezone: 'America/Denver',
    targets: targetsPayload(),
    totals: totalsOf(meals),
    meals,
    workouts: await listWorkouts(db, date),
    weight: await weightOn(db, date),
    goal: goalSnapshot(history, today),
    updatedAt: await updatedAt(db),
  };
}

export async function widgetFor(db, today) {
  return widgetPayload({
    today,
    meals: await listMeals(db, today),
    history: await listWeights(db),
    updatedAt: await updatedAt(db),
  });
}
