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

export function openDatabase(dbPath = defaultDbPath) {
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA busy_timeout = 3000');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(SCHEMA);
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
  };
}

export function listMeals(db, date) {
  return db.prepare(`
    SELECT * FROM meals WHERE date = ? ORDER BY created_at ASC, id ASC
  `).all(date).map(mapMeal);
}

export function listWorkouts(db, date) {
  return db.prepare(`
    SELECT * FROM workouts WHERE date = ? ORDER BY created_at ASC, id ASC
  `).all(date).map(mapWorkout);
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
