import './quiet.js';
import express from 'express';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MEAL_TYPES,
  WORKOUT_SOURCES,
  denverToday,
  isISODate,
  round1,
} from './nutrition.js';
import {
  createMeal,
  createWorkout,
  dayPayload,
  defaultDbPath,
  deleteMeal,
  deleteWorkout,
  openDatabase,
  updateMeal,
  updateWorkout,
  upsertWeight,
  widgetFor,
} from './db.js';
import { renderScript } from './script.js';
import {
  authorizeUrl,
  consumeState,
  exchangeCode,
  maybeAutoSync,
  stravaConfigured,
  stravaConnected,
  stravaErrorInfo,
  stravaStatus,
  syncStrava,
  todayWorkoutSummary,
} from './strava.js';
import { clearStravaTokens } from './db.js';

const publicDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function originOf(req) {
  const host = req.get('host');
  if (!host || /[\s/<>"\\]/.test(host)) throw httpError(400, 'Bad host');
  const proto = req.protocol === 'https' ? 'https' : 'http';
  return `${proto}://${host}`;
}

function cleanText(value, field, { min = 1, max = 120, required = true } = {}) {
  if (value == null || value === '') {
    if (!required) return null;
    throw httpError(400, `${field} is required`);
  }
  const text = String(value).replace(/[\u0000-\u001F\u007F]/g, '').trim();
  if (text.length < min) {
    if (!required) return null;
    throw httpError(400, `${field} is required`);
  }
  if (text.length > max) throw httpError(400, `${field} is too long`);
  return text;
}

function parseNumber(value, field, { min = 0, max = 20000, required = true } = {}) {
  if (value == null || value === '') {
    if (!required) return null;
    throw httpError(400, `${field} is required`);
  }
  const n = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isFinite(n)) throw httpError(400, `${field} must be a number`);
  if (n < min || n > max) throw httpError(400, `${field} is out of range`);
  return round1(n);
}

function parseDate(value, field = 'date') {
  if (typeof value !== 'string' || !isISODate(value)) {
    throw httpError(400, `${field} must be YYYY-MM-DD`);
  }
  return value;
}

function parseMealType(value) {
  if (value == null || value === '') return 'Snack';
  const found = MEAL_TYPES.find((type) => type.toLowerCase() === String(value).trim().toLowerCase());
  if (!found) throw httpError(400, 'mealType must be Breakfast, Lunch, Dinner, Snack, or Other');
  return found;
}

function parseSource(value) {
  if (value == null || value === '') return 'peloton';
  const found = WORKOUT_SOURCES.find((source) => source === String(value).trim().toLowerCase());
  if (!found) throw httpError(400, 'source must be peloton, strava, or other');
  return found;
}

function parseId(raw) {
  if (!/^\d+$/.test(String(raw))) return null;
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n <= 0) return null;
  return n;
}

function readBody(req) {
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
    throw httpError(400, 'Expected a JSON object');
  }
  return req.body;
}

function mealFields(body) {
  return {
    date: parseDate(body.date),
    mealType: parseMealType(body.mealType),
    name: cleanText(body.name, 'name', { max: 140 }),
    calories: parseNumber(body.calories, 'calories', { max: 10000 }),
    protein: parseNumber(body.protein ?? 0, 'protein', { max: 1000 }),
    carbs: parseNumber(body.carbs ?? 0, 'carbs', { max: 1000 }),
    fat: parseNumber(body.fat ?? 0, 'fat', { max: 1000 }),
    fiber: parseNumber(body.fiber ?? 0, 'fiber', { max: 1000 }),
  };
}

function workoutFields(body) {
  return {
    date: parseDate(body.date),
    name: cleanText(body.name, 'name', { max: 140 }),
    source: parseSource(body.source),
    calories: parseNumber(body.calories, 'calories', { required: false, max: 10000 }),
    durationMin: parseNumber(body.durationMin, 'durationMin', { required: false, max: 1440 }),
    outputKj: parseNumber(body.outputKj, 'outputKj', { required: false, max: 20000 }),
    notes: cleanText(body.notes, 'notes', { required: false, max: 280 }),
    sportType: cleanText(body.sportType, 'sportType', { required: false, max: 40 }),
  };
}

function wrap(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

export async function createApp({ dbPath } = {}) {
  const db = await openDatabase(dbPath);
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.locals.db = db;
  app.locals.close = () => db.close();
  app.locals.storage = db.kind;

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Robots-Tag', 'noindex');
    res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'; script-src 'self'; base-uri 'none'; form-action 'self'");
    next();
  });
  app.use(express.json({ limit: '32kb' }));
  app.use('/api', (req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.get('/api/widget', wrap(async (req, res) => {
    await maybeAutoSync(db);
    const today = denverToday();
    res.json({ ...(await widgetFor(db, today)), workouts: await todayWorkoutSummary(db, today) });
  }));

  app.get('/api/scriptable.js', wrap(async (req, res) => {
    res.type('application/javascript; charset=utf-8');
    res.send(renderScript(originOf(req)));
  }));

  app.get('/api/day/:date', wrap(async (req, res) => {
    const today = denverToday();
    const date = req.params.date === 'today' ? today : parseDate(req.params.date);
    if (date === today) await maybeAutoSync(db);
    res.json(await dayPayload(db, date, today));
  }));

  app.get('/api/strava/status', wrap(async (req, res) => {
    res.json(await stravaStatus(db));
  }));

  app.get('/api/strava/connect', wrap(async (req, res) => {
    if (!stravaConfigured()) {
      res.redirect(302, '/?strava=unconfigured');
      return;
    }
    const url = authorizeUrl(req);
    if (!url) throw httpError(400, 'Bad host');
    res.redirect(302, url);
  }));

  app.get('/api/strava/callback', wrap(async (req, res) => {
    if (!stravaConfigured()) {
      res.redirect(302, '/?strava=unconfigured');
      return;
    }
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    if (req.query.error || !code || !consumeState(req.query.state)) {
      res.redirect(302, '/?strava=error');
      return;
    }
    try {
      await exchangeCode(db, code, typeof req.query.scope === 'string' ? req.query.scope : null);
    } catch (error) {
      console.warn('Strava connect failed:', stravaErrorInfo(error).code);
      res.redirect(302, '/?strava=error');
      return;
    }
    try {
      await syncStrava(db);
    } catch (error) {
      console.warn('Strava initial sync failed:', stravaErrorInfo(error).code);
    }
    if (!process.env.STRAVA_REFRESH_TOKEN) {
      console.log('Strava connected. To stay connected after a Render restart, set STRAVA_REFRESH_TOKEN in the Render environment (copy it from Strava only if needed; it is stored in the database meanwhile).');
    }
    res.redirect(302, '/?strava=connected');
  }));

  app.post('/api/strava/sync', wrap(async (req, res) => {
    if (!stravaConfigured()) {
      res.status(409).json({ error: 'Strava is not configured', code: 'unconfigured', ...await stravaStatus(db) });
      return;
    }
    if (!(await stravaConnected(db))) {
      res.status(409).json({ error: 'Strava is not connected', code: 'not_connected', ...await stravaStatus(db) });
      return;
    }
    try {
      const result = await syncStrava(db);
      const status = await stravaStatus(db);
      res.json({ ...result, workouts: status.recentWorkouts, todayWorkouts: status.todayWorkouts, status });
    } catch (error) {
      const info = stravaErrorInfo(error);
      console.warn('Strava sync failed:', info.code);
      res.status(info.status).json({ error: info.message, code: info.code });
    }
  }));

  app.post('/api/strava/disconnect', wrap(async (req, res) => {
    await clearStravaTokens(db);
    res.json({ ok: true, ...await stravaStatus(db) });
  }));

  app.post('/api/meals', wrap(async (req, res) => {
    const meal = await createMeal(db, mealFields(readBody(req)));
    res.status(201).json(meal);
  }));

  app.put('/api/meals/:id', wrap(async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) throw httpError(400, 'Invalid meal id');
    const meal = await updateMeal(db, id, mealFields(readBody(req)));
    if (!meal) throw httpError(404, 'Meal not found');
    res.json(meal);
  }));

  app.delete('/api/meals/:id', wrap(async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) throw httpError(400, 'Invalid meal id');
    if (!(await deleteMeal(db, id))) throw httpError(404, 'Meal not found');
    res.status(204).end();
  }));

  app.post('/api/weight', wrap(async (req, res) => {
    const body = readBody(req);
    const date = parseDate(body.date);
    const lbs = parseNumber(body.lbs, 'lbs', { min: 50, max: 700 });
    res.status(201).json(await upsertWeight(db, date, lbs));
  }));

  app.post('/api/workouts', wrap(async (req, res) => {
    res.status(201).json(await createWorkout(db, workoutFields(readBody(req))));
  }));

  app.put('/api/workouts/:id', wrap(async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) throw httpError(400, 'Invalid workout id');
    const workout = await updateWorkout(db, id, workoutFields(readBody(req)));
    if (!workout) throw httpError(404, 'Workout not found');
    res.json(workout);
  }));

  app.delete('/api/workouts/:id', wrap(async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) throw httpError(400, 'Invalid workout id');
    if (!(await deleteWorkout(db, id))) throw httpError(404, 'Workout not found');
    res.status(204).end();
  }));

  app.use('/api', (req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  app.get(['/apple-touch-icon.png', '/apple-touch-icon-precomposed.png'], (req, res) => {
    res.sendFile(join(publicDir, 'icon-180.png'));
  });

  app.use(express.static(publicDir, {
    index: 'index.html',
    setHeaders(res, filePath) {
      if (/\.(html|css|js)$/.test(filePath)) res.setHeader('Cache-Control', 'no-cache');
    },
  }));

  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error.type === 'entity.parse.failed') {
      res.status(400).json({ error: 'Invalid JSON' });
      return;
    }
    if (error.type === 'entity.too.large') {
      res.status(413).json({ error: 'Payload too large' });
      return;
    }
    const status = error.status || 500;
    if (status >= 500) console.error(error);
    res.status(status).json({ error: status >= 500 ? 'Something went wrong' : error.message });
  });

  return app;
}
