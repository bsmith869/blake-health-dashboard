import './quiet.js';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import {
  DISPLAY_NAME,
  goalSnapshot,
  targetsPayload,
  totalsOf,
  widgetPayload,
} from './nutrition.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const defaultDbPath = join(root, 'data', 'nutrition.db');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS meals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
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
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL UNIQUE,
  lbs REAL NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS workouts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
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

function ensureWorkoutColumns(db) {
  const columns = new Set(db.prepare(`PRAGMA table_info(workouts)`).all().map((col) => col.name));
  if (!columns.has('strava_id')) db.exec('ALTER TABLE workouts ADD COLUMN strava_id INTEGER');
  if (!columns.has('sport_type')) db.exec('ALTER TABLE workouts ADD COLUMN sport_type TEXT');
  if (!columns.has('start_time')) db.exec('ALTER TABLE workouts ADD COLUMN start_time TEXT');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS workouts_strava_id ON workouts(strava_id)');
}

export function openDatabase(dbPath = defaultDbPath) {
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA busy_timeout = 3000');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(SCHEMA);
  ensureWorkoutColumns(db);
  seedIfEmpty(db);
  return db;
}

function seedIfEmpty(db) {
  const existing = db.prepare(`SELECT value FROM meta WHERE key = 'seeded'`).get();
  if (existing) return;
  const now = '2026-12-21T15:00:00.000Z';
  db.exec('BEGIN');
  try {
    const insertMeal = db.prepare(`
      INSERT INTO meals (date, meal_type, name, calories, protein, carbs, fat, fiber, created_at, updated_at)
      VALUES ('2026-12-21', ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const [createdAt, mealType, name, calories, protein, carbs, fat, fiber] of SEED_MEALS) {
      insertMeal.run(mealType, name, calories, protein, carbs, fat, fiber, createdAt, createdAt);
    }
    db.prepare(`
      INSERT INTO weights (date, lbs, created_at, updated_at)
      VALUES ('2026-12-21', 178, ?, ?)
    `).run(now, now);
    db.prepare(`
      INSERT INTO workouts (date, name, source, calories, duration_min, output_kj, notes, created_at, updated_at)
      VALUES ('2026-12-21', 'Morning Peloton ride', 'peloton', NULL, NULL, NULL, ?, ?, ?)
    `).run(
      'Placeholder - edit with Strava calories, duration, and output.',
      '2026-12-21T14:30:00.000Z',
      '2026-12-21T14:30:00.000Z',
    );
    db.prepare(`INSERT INTO meta (key, value) VALUES ('seeded', '1')`).run();
    db.prepare(`INSERT INTO meta (key, value) VALUES ('updated_at', ?)`).run(now);
    db.prepare(`INSERT INTO meta (key, value) VALUES ('display_name', ?)`).run(DISPLAY_NAME);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function touch(db, iso = new Date().toISOString()) {
  db.prepare(`
    INSERT INTO meta (key, value) VALUES ('updated_at', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(iso);
  return iso;
}

export function updatedAt(db) {
  const row = db.prepare(`SELECT value FROM meta WHERE key = 'updated_at'`).get();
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

export function listMeals(db, date) {
  return db.prepare(`
    SELECT * FROM meals WHERE date = ? ORDER BY created_at ASC, id ASC
  `).all(date).map(mapMeal);
}

// Diary workouts for a date, including Strava-synced rows stored in the same table.
export function listWorkouts(db, date) {
  const rows = db.prepare(`
    SELECT * FROM workouts WHERE date = ? ORDER BY created_at ASC, id ASC
  `).all(date);
  const hasSynced = rows.some((row) => row.strava_id != null);
  return rows
    .filter((row) => !(hasSynced && isPlaceholder(row)))
    .map(mapWorkout)
    .sort(byStart);
}

export function listStravaWorkouts(db, limit = 12) {
  return db.prepare(`
    SELECT * FROM workouts WHERE strava_id IS NOT NULL
    ORDER BY date DESC, start_time DESC, strava_id DESC LIMIT ?
  `).all(limit).map(mapWorkout);
}

export function upsertStravaWorkout(db, row) {
  const now = new Date().toISOString();
  db.prepare(`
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
  `).run(
    row.date, row.name, row.calories, row.durationMin, row.kilojoules, now, now,
    row.stravaId, row.sportType, row.startTime,
  );
}

export function removePlaceholders(db, date) {
  const rows = db.prepare(`SELECT id, notes FROM workouts WHERE date = ? AND strava_id IS NULL`).all(date);
  const ids = rows.filter(isPlaceholder).map((row) => Number(row.id));
  for (const id of ids) db.prepare(`DELETE FROM workouts WHERE id = ?`).run(id);
  return ids.length;
}

export function getMeta(db, key) {
  const row = db.prepare(`SELECT value FROM meta WHERE key = ?`).get(key);
  return row ? row.value : null;
}

export function setMeta(db, key, value) {
  db.prepare(`
    INSERT INTO meta (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(key, String(value ?? ''));
}

export function getStravaTokens(db) {
  const row = db.prepare(`SELECT * FROM strava_tokens WHERE id = 1`).get();
  if (!row) return null;
  return {
    accessToken: row.access_token,
    refreshToken: row.refresh_token,
    expiresAt: row.expires_at == null ? 0 : Number(row.expires_at),
    athleteId: row.athlete_id == null ? null : Number(row.athlete_id),
    athleteName: row.athlete_name,
  };
}

export function saveStravaTokens(db, tokens) {
  db.prepare(`
    INSERT INTO strava_tokens (id, access_token, refresh_token, expires_at, athlete_id, athlete_name, updated_at)
    VALUES (1, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      access_token = excluded.access_token,
      refresh_token = excluded.refresh_token,
      expires_at = excluded.expires_at,
      athlete_id = COALESCE(excluded.athlete_id, strava_tokens.athlete_id),
      athlete_name = COALESCE(excluded.athlete_name, strava_tokens.athlete_name),
      updated_at = excluded.updated_at
  `).run(
    tokens.accessToken ?? null,
    tokens.refreshToken ?? null,
    tokens.expiresAt ?? null,
    tokens.athleteId ?? null,
    tokens.athleteName ?? null,
    new Date().toISOString(),
  );
}

export function clearStravaTokens(db) {
  db.prepare(`DELETE FROM strava_tokens`).run();
  setMeta(db, 'strava_disconnected', '1');
}

export function listWeights(db) {
  return db.prepare(`SELECT date, lbs FROM weights ORDER BY date ASC`).all().map((row) => ({
    date: row.date,
    lbs: row.lbs,
  }));
}

export function weightOn(db, date) {
  const row = db.prepare(`SELECT date, lbs FROM weights WHERE date = ?`).get(date);
  return row ? { date: row.date, lbs: row.lbs } : null;
}

export function getMeal(db, id) {
  return mapMeal(db.prepare(`SELECT * FROM meals WHERE id = ?`).get(id));
}

export function getWorkout(db, id) {
  return mapWorkout(db.prepare(`SELECT * FROM workouts WHERE id = ?`).get(id));
}

export function createMeal(db, fields) {
  const now = new Date().toISOString();
  const result = db.prepare(`
    INSERT INTO meals (date, meal_type, name, calories, protein, carbs, fat, fiber, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    fields.date,
    fields.mealType,
    fields.name,
    fields.calories,
    fields.protein,
    fields.carbs,
    fields.fat,
    fields.fiber,
    now,
    now,
  );
  touch(db, now);
  return getMeal(db, Number(result.lastInsertRowid));
}

export function updateMeal(db, id, fields) {
  const now = new Date().toISOString();
  const result = db.prepare(`
    UPDATE meals
    SET date = ?, meal_type = ?, name = ?, calories = ?, protein = ?, carbs = ?, fat = ?, fiber = ?, updated_at = ?
    WHERE id = ?
  `).run(
    fields.date,
    fields.mealType,
    fields.name,
    fields.calories,
    fields.protein,
    fields.carbs,
    fields.fat,
    fields.fiber,
    now,
    id,
  );
  if (!result.changes) return null;
  touch(db, now);
  return getMeal(db, id);
}

export function deleteMeal(db, id) {
  const result = db.prepare(`DELETE FROM meals WHERE id = ?`).run(id);
  if (!result.changes) return false;
  touch(db);
  return true;
}

export function upsertWeight(db, date, lbs) {
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO weights (date, lbs, created_at, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(date) DO UPDATE SET lbs = excluded.lbs, updated_at = excluded.updated_at
  `).run(date, lbs, now, now);
  touch(db, now);
  return weightOn(db, date);
}

export function createWorkout(db, fields) {
  const now = new Date().toISOString();
  const result = db.prepare(`
    INSERT INTO workouts (date, name, source, calories, duration_min, output_kj, notes, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    fields.date,
    fields.name,
    fields.source,
    fields.calories,
    fields.durationMin,
    fields.outputKj,
    fields.notes,
    now,
    now,
  );
  touch(db, now);
  return getWorkout(db, Number(result.lastInsertRowid));
}

export function updateWorkout(db, id, fields) {
  const now = new Date().toISOString();
  const result = db.prepare(`
    UPDATE workouts
    SET date = ?, name = ?, source = ?, calories = ?, duration_min = ?, output_kj = ?, notes = ?, updated_at = ?
    WHERE id = ?
  `).run(
    fields.date,
    fields.name,
    fields.source,
    fields.calories,
    fields.durationMin,
    fields.outputKj,
    fields.notes,
    now,
    id,
  );
  if (!result.changes) return null;
  touch(db, now);
  return getWorkout(db, id);
}

export function deleteWorkout(db, id) {
  const result = db.prepare(`DELETE FROM workouts WHERE id = ?`).run(id);
  if (!result.changes) return false;
  touch(db);
  return true;
}

export function dayPayload(db, date, today) {
  const meals = listMeals(db, date);
  const history = listWeights(db);
  return {
    displayName: DISPLAY_NAME,
    date,
    today,
    timezone: 'America/Denver',
    targets: targetsPayload(),
    totals: totalsOf(meals),
    meals,
    workouts: listWorkouts(db, date),
    weight: weightOn(db, date),
    goal: goalSnapshot(history, today),
    updatedAt: updatedAt(db),
  };
}

export function widgetFor(db, today) {
  return widgetPayload({
    today,
    meals: listMeals(db, today),
    history: listWeights(db),
    updatedAt: updatedAt(db),
  });
}
