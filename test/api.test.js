import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createApp } from '../lib/app.js';
import { denverToday } from '../lib/nutrition.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const tempDir = mkdtempSync(path.join(tmpdir(), 'blake-nutrition-'));
const dbPath = path.join(tempDir, 'nutrition.db');
let server;
let base;

function formatMacro(value) {
  const rounded = Math.round(Number(value) * 10) / 10;
  if (Math.abs(rounded - Math.round(rounded)) < 0.05) return String(Math.round(rounded));
  return rounded.toFixed(1);
}

function formatKcal(value) {
  const rounded = Math.round(Number(value));
  const digits = String(Math.abs(rounded));
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function expectedCalorieColor(calories) {
  const consumed = Number(calories.consumed) || 0;
  const target = Number(calories.target) || 0;
  const min = calories.min == null ? target : Number(calories.min);
  const max = calories.max == null ? target : Number(calories.max);
  if (consumed > max) return '#ff4d55';
  if (consumed > target) return '#ff8b6b';
  if (consumed >= min || (target > 0 && consumed >= target * 0.9)) return '#ffc857';
  return '#3ddc97';
}

async function request(urlPath, options = {}) {
  const response = await fetch(`${base}${urlPath}`, options);
  const text = await response.text();
  let body = null;
  if (text) {
    try { body = JSON.parse(text); } catch { body = text; }
  }
  return { response, body, text };
}

function runWidget(code, { family = 'medium', runsInWidget = true, failNet = false, cacheDir }) {
  const texts = [];
  const contexts = [];
  class Size {
    constructor(width, height) { this.width = width; this.height = height; }
  }
  class Point {
    constructor(x, y) { this.x = x; this.y = y; }
  }
  class Rect {
    constructor(x, y, width, height) {
      this.x = x; this.y = y; this.width = width; this.height = height;
    }
  }
  class Color {
    constructor(hex, alpha = 1) { this.hex = hex; this.alpha = alpha; }
  }
  class Path {
    constructor() { this.cmds = []; }
    move(point) { this.cmds.push(['move', point]); }
    addLine(point) { this.cmds.push(['line', point]); }
    addEllipse(rect) { this.cmds.push(['ellipse', rect]); }
    addRoundedRect(rect, w, h) { this.cmds.push(['round', rect, w, h]); }
    closeSubpath() { this.cmds.push(['close']); }
  }
  const font = (weight) => (size) => ({ weight, size });
  const Font = {
    boldSystemFont: font('bold'),
    mediumSystemFont: font('medium'),
    semiboldSystemFont: font('semibold'),
    regularSystemFont: font('regular'),
    boldMonospacedSystemFont: font('mono'),
  };
  class DrawContext {
    constructor() {
      this.ops = [];
      this.respectScreenScale = false;
      this.opaque = false;
    }
    set size(value) { this._size = value; }
    get size() { return this._size; }
    setFillColor(color) { this._fill = color; }
    setStrokeColor(color) { this._stroke = color; }
    setLineWidth(width) { this._lineWidth = width; }
    setFont(value) { this._font = value; }
    setTextColor(color) { this._text = color; }
    setTextAlignedLeft() { this._align = 'left'; }
    setTextAlignedCenter() { this._align = 'center'; }
    setTextAlignedRight() { this._align = 'right'; }
    fillRect(rect) { this.ops.push({ op: 'fillRect', rect, color: this._fill }); }
    fillEllipse(rect) { this.ops.push({ op: 'fillEllipse', rect, color: this._fill }); }
    strokeEllipse(rect) { this.ops.push({ op: 'strokeEllipse', rect, color: this._stroke }); }
    addPath(path) { this._path = path; }
    strokePath() { this.ops.push({ op: 'strokePath', color: this._stroke, path: this._path }); }
    fillPath() { this.ops.push({ op: 'fillPath', color: this._fill, path: this._path }); }
    drawTextInRect(text, rect) {
      const value = String(text);
      texts.push(value);
      this.ops.push({ op: 'text', text: value, rect, align: this._align });
    }
    getImage() {
      return { ops: this.ops, width: this._size.width, height: this._size.height };
    }
  }
  class ListWidget {
    constructor() {
      this.presented = null;
    }
    setPadding() {}
    async presentSmall() { this.presented = 'small'; }
    async presentMedium() { this.presented = 'medium'; }
    async presentLarge() { this.presented = 'large'; }
  }
  class Request {
    constructor(url) { this.url = url; this.timeoutInterval = 60; }
    async loadJSON() {
      if (failNet) throw new Error('offline');
      const response = await fetch(this.url);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.json();
    }
  }
  class FileManager {
    static local() { return new FileManager(); }
    documentsDirectory() { return cacheDir; }
    joinPath(dir, name) { return path.join(dir, name); }
    fileExists(file) {
      try { return statSync(file).isFile(); } catch { return false; }
    }
    readString(file) { return readFileSync(file, 'utf8'); }
    writeString(file, contents) { writeFileSync(file, contents); }
  }
  const config = { widgetFamily: family, runsInWidget };
  const Script = {
    widget: null,
    done: false,
    setWidget(widget) { this.widget = widget; },
    complete() { this.done = true; },
  };
  const originalDraw = DrawContext;
  const TrackingDraw = class extends originalDraw {
    constructor() {
      super();
      contexts.push(this);
    }
  };
  const runner = new Function(
    'ListWidget', 'DrawContext', 'Path', 'Color', 'Font', 'Size', 'Point', 'Rect',
    'Request', 'FileManager', 'config', 'Script',
    `return (async () => {\n${code}\n})()`,
  );
  return runner(
    ListWidget, TrackingDraw, Path, Color, Font, Size, Point, Rect,
    Request, FileManager, config, Script,
  ).then(() => ({
    texts,
    Script,
    image: Script.widget && Script.widget.backgroundImage,
    presented: Script.widget && Script.widget.presented,
    url: Script.widget && Script.widget.url,
    refreshAfterDate: Script.widget && Script.widget.refreshAfterDate,
    contexts,
  }));
}

before(async () => {
  const app = await createApp({ dbPath });
  server = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  rmSync(tempDir, { recursive: true, force: true });
});

test('seeded diary, widget JSON, and script', async () => {
  const today = denverToday();
  const seeded = await request('/api/day/2026-12-21');
  assert.equal(seeded.response.status, 200);
  assert.equal(seeded.body.displayName, 'Blake');
  assert.equal(seeded.body.timezone, 'America/Denver');
  assert.equal(seeded.body.totals.calories, 1250);
  assert.equal(seeded.body.totals.protein, 61);
  assert.equal(seeded.body.totals.carbs, 127);
  assert.equal(seeded.body.totals.fat, 53.5);
  assert.equal(seeded.body.totals.fiber, 9);
  assert.equal(seeded.body.meals.length, 4);
  assert.equal(seeded.body.meals[0].name, 'Chick-fil-A Egg White Grill (no cheese)');
  assert.equal(seeded.body.meals[2].name, 'Snarf\'s 7" Turkey & Swiss (no mustard, with mayo & veggies)');
  assert.equal(seeded.body.weight.lbs, 178);
  assert.equal(seeded.body.workouts.length, 1);
  assert.equal(seeded.body.workouts[0].name, 'Morning Peloton ride');
  assert.equal(seeded.body.workouts[0].source, 'peloton');
  assert.equal(seeded.body.workouts[0].calories, null);
  assert.equal(seeded.body.goal.startLbs, 178);
  assert.equal(seeded.body.goal.goalLbs, 165);
  assert.equal(seeded.body.goal.targetDate, '2027-03-01');
  assert.equal(seeded.body.goal.daysTotal, 70);
  assert.equal(seeded.body.goal.weeklyPace, 1.3);
  assert.equal(seeded.body.targets.protein.target, 185);
  assert.equal(seeded.body.targets.fat.max, 65);

  const todayRes = await request('/api/day/today');
  assert.equal(todayRes.body.date, today);
  assert.equal(todayRes.body.today, today);

  const widget = await request('/api/widget');
  assert.equal(widget.response.status, 200);
  assert.equal(widget.response.headers.get('access-control-allow-origin'), '*');
  assert.equal(widget.body.name, 'Blake');
  assert.equal(widget.body.date, today);
  assert.equal(widget.body.calories.target, 2150);
  assert.equal(widget.body.calories.min, 2100);
  assert.equal(widget.body.calories.max, 2200);
  assert.equal(widget.body.weight.start, 178);
  assert.equal(widget.body.weight.goal, 165);
  assert.equal(widget.body.weight.startDate, '2026-12-21');
  assert.equal(widget.body.weight.targetDate, '2027-03-01');
  assert.ok(Array.isArray(widget.body.weight.history));
  assert.ok(widget.body.weight.history.some((row) => row.date === '2026-12-21' && row.lbs === 178));
  assert.equal(typeof widget.body.updatedAt, 'string');
  if (today === '2026-12-21') {
    assert.equal(widget.body.calories.consumed, 1250);
    assert.equal(widget.body.calories.remaining, 900);
    assert.equal(widget.body.macros.protein.consumed, 61);
    assert.equal(widget.body.macros.carbs.consumed, 127);
    assert.equal(widget.body.macros.fat.consumed, 53.5);
    assert.equal(widget.body.macros.fiber.consumed, 9);
    assert.equal(widget.body.weight.current, 178);
    assert.equal(widget.body.weight.daysLeft, 70);
  }
  assert.equal(JSON.stringify(widget.body).includes('@'), false);

  const scriptRes = await request('/api/scriptable.js');
  assert.equal(scriptRes.response.status, 200);
  assert.match(scriptRes.response.headers.get('content-type'), /javascript/);
  assert.match(scriptRes.text, new RegExp(base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '/api/widget'));
  assert.match(scriptRes.text, /DrawContext/);
  assert.match(scriptRes.text, /FileManager\.local/);
  assert.match(scriptRes.text, /widget\.url = DASHBOARD_URL/);
  assert.match(scriptRes.text, /widgetFamily/);
  assert.doesNotMatch(scriptRes.text, /__API_URL__/);
  assert.equal(scriptRes.text.includes('@'), false);
  const scriptFile = path.join(tempDir, 'widget.js');
  writeFileSync(scriptFile, scriptRes.text);
  const checked = spawnSync(process.execPath, ['--experimental-default-type=module', '--check', scriptFile], { encoding: 'utf8' });
  assert.equal(checked.status, 0, checked.stderr);

  const cacheDir = path.join(tempDir, 'cache');
  const { mkdirSync } = await import('node:fs');
  mkdirSync(cacheDir);
  const medium = await runWidget(scriptRes.text, { family: 'medium', cacheDir });
  assert.equal(medium.Script.done, true);
  assert.equal(medium.url, `${base}/`);
  assert.ok(medium.refreshAfterDate instanceof Date);
  assert.ok(medium.refreshAfterDate.getTime() > Date.now());
  assert.equal(medium.image.width, 338);
  assert.equal(medium.image.height, 158);
  const mediumText = medium.texts.join('\n');
  assert.match(mediumText, /BLAKE/);
  assert.match(mediumText, /Protein/);
  assert.match(mediumText, /Carbs/);
  assert.match(mediumText, /Fat/);
  assert.match(mediumText, /Fiber/);
  assert.match(mediumText, new RegExp(formatKcal(Math.abs(widget.body.calories.remaining))));
  assert.match(mediumText, widget.body.calories.remaining < 0 ? /OVER/ : /LEFT/);
  const arc = medium.image.ops
    .filter((op) => op.op === 'strokePath' && op.path && op.path.cmds.length > 20)
    .sort((a, b) => b.path.cmds.length - a.path.cmds.length)[0];
  if (widget.body.calories.consumed > 0) {
    assert.ok(arc, 'calorie ring arc was drawn');
    assert.equal(String(arc.color.hex).toLowerCase(), expectedCalorieColor(widget.body.calories));
  }
  assert.ok(medium.image.ops.some((op) => op.op === 'fillPath' && String(op.color.hex).toLowerCase() === '#3ec6e0'));

  const large = await runWidget(scriptRes.text, { family: 'large', cacheDir });
  assert.equal(large.image.width, 338);
  assert.equal(large.image.height, 354);
  const largeText = large.texts.join('\n');
  assert.match(largeText, /178\.0|WEIGHT/);
  assert.match(largeText, /protein left|protein over/);
  assert.match(largeText, /fiber left|fiber over/);
  const largeStrokes = large.image.ops.filter((op) => op.op === 'strokePath').length;
  const mediumStrokes = medium.image.ops.filter((op) => op.op === 'strokePath').length;
  assert.ok(largeStrokes > mediumStrokes, 'large widget draws the weight trend');

  const small = await runWidget(scriptRes.text, { family: 'small', cacheDir });
  assert.equal(small.image.width, 158);
  assert.equal(small.image.height, 158);
  assert.match(small.texts.join('\n'), /protein/);

  const accessory = await runWidget(scriptRes.text, { family: 'accessoryCircular', cacheDir });
  assert.equal(accessory.image.width, 158);

  const preview = await runWidget(scriptRes.text, { family: 'large', runsInWidget: false, cacheDir });
  assert.equal(preview.presented, 'large');

  const offline = await runWidget(scriptRes.text, { family: 'medium', failNet: true, cacheDir });
  assert.match(offline.texts.join('\n'), /OFFLINE/);
  assert.equal(offline.url, `${base}/`);

  const emptyDir = path.join(tempDir, 'empty-cache');
  mkdirSync(emptyDir);
  const disconnected = await runWidget(scriptRes.text, { family: 'large', failNet: true, cacheDir: emptyDir });
  assert.match(disconnected.texts.join('\n'), /Offline/);
  assert.equal(disconnected.url, `${base}/`);
});

test('meals, weight, and workouts can be logged and edited', async () => {
  const created = await request('/api/meals', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      date: '2026-12-22',
      mealType: 'dinner',
      name: 'O\'Brien bowl; DROP TABLE meals',
      calories: 400,
      protein: 35,
      carbs: 20,
      fat: 12,
      fiber: 6,
    }),
  });
  assert.equal(created.response.status, 201);
  assert.equal(created.body.mealType, 'Dinner');
  assert.equal(created.body.name, 'O\'Brien bowl; DROP TABLE meals');
  const day = await request('/api/day/2026-12-22');
  assert.equal(day.body.totals.calories, 400);
  assert.equal(day.body.meals.length, 1);

  const updated = await request(`/api/meals/${created.body.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      date: '2026-12-22',
      mealType: 'Dinner',
      name: 'Edited bowl',
      calories: 410,
      protein: 36,
      carbs: 21,
      fat: 12.5,
      fiber: 7,
    }),
  });
  assert.equal(updated.response.status, 200);
  assert.equal(updated.body.calories, 410);
  assert.equal(updated.body.fat, 12.5);

  const removed = await request(`/api/meals/${created.body.id}`, { method: 'DELETE' });
  assert.equal(removed.response.status, 204);
  const afterDelete = await request('/api/day/2026-12-22');
  assert.equal(afterDelete.body.meals.length, 0);

  const missing = await request('/api/meals/99999', { method: 'DELETE' });
  assert.equal(missing.response.status, 404);

  const bad = await request('/api/meals', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ date: '2026-12-22', calories: 10 }),
  });
  assert.equal(bad.response.status, 400);

  const badDate = await request('/api/day/2026-13-40');
  assert.equal(badDate.response.status, 400);

  const first = await request('/api/weight', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ date: '2026-12-22', lbs: 177.4 }),
  });
  assert.equal(first.response.status, 201);
  const second = await request('/api/weight', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ date: '2026-12-22', lbs: 177.1 }),
  });
  assert.equal(second.body.lbs, 177.1);
  const weighed = await request('/api/day/2026-12-22');
  assert.equal(weighed.body.goal.history.filter((row) => row.date === '2026-12-22').length, 1);
  if (denverToday() === '2026-12-21') {
    const widget = await request('/api/widget');
    assert.equal(widget.body.weight.current, 178);
    assert.equal(widget.body.weight.history.length, 2);
  }
  const tooLight = await request('/api/weight', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ date: '2026-12-22', lbs: 10 }),
  });
  assert.equal(tooLight.response.status, 400);

  const workout = await request('/api/workouts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      date: '2026-12-21',
      name: 'Evening walk',
      source: 'strava',
      calories: 180,
      durationMin: 35,
      outputKj: 90,
      notes: 'Easy',
    }),
  });
  assert.equal(workout.response.status, 201);
  const edited = await request(`/api/workouts/${workout.body.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      date: '2026-12-21',
      name: 'Evening walk',
      source: 'strava',
      calories: 190,
      durationMin: 36,
      outputKj: 95,
      notes: 'Easy',
    }),
  });
  assert.equal(edited.body.calories, 190);
  assert.equal(edited.body.source, 'strava');
  const deletedWorkout = await request(`/api/workouts/${workout.body.id}`, { method: 'DELETE' });
  assert.equal(deletedWorkout.response.status, 204);
  const stillThere = await request('/api/day/2026-12-21');
  assert.equal(stillThere.body.workouts.length, 1);
  assert.equal(stillThere.body.totals.calories, 1250);

  const over = await request('/api/meals', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      date: denverToday(),
      mealType: 'Snack',
      name: 'Test surplus',
      calories: 2000,
      protein: 0,
      carbs: 0,
      fat: 0,
      fiber: 0,
    }),
  });
  assert.equal(over.response.status, 201);
  const hot = await request('/api/widget');
  assert.ok(hot.body.calories.consumed >= 2000);
  assert.ok(hot.body.calories.remaining < 0);
  const scriptRes = await request('/api/scriptable.js');
  const cacheDir = path.join(tempDir, 'over-cache');
  const { mkdirSync } = await import('node:fs');
  mkdirSync(cacheDir, { recursive: true });
  const drawn = await runWidget(scriptRes.text, { family: 'medium', cacheDir });
  assert.match(drawn.texts.join('\n'), /OVER/);
  const hotArc = drawn.image.ops.find((op) => (
    (op.op === 'strokeEllipse' || op.op === 'strokePath') &&
    op.color && String(op.color.hex).toLowerCase() === '#ff4d55'
  ));
  assert.ok(hotArc, 'over-budget ring uses the red stroke');
  const cleanup = await request(`/api/meals/${over.body.id}`, { method: 'DELETE' });
  assert.equal(cleanup.response.status, 204);
});

test('pages, icons, and source stay free of contact details', async () => {
  for (const asset of ['/', '/styles.css', '/app.js', '/manifest.webmanifest', '/favicon.ico', '/favicon.png', '/icon-180.png', '/icon-512.png', '/fonts/outfit-latin-400-normal.woff2', '/apple-touch-icon.png']) {
    const response = await fetch(`${base}${asset}`);
    assert.equal(response.status, 200, asset);
  }
  const html = await (await fetch(`${base}/`)).text();
  assert.match(html, /apple-mobile-web-app-capable/);
  assert.match(html, /Blake/);
  assert.doesNotMatch(html, /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  const manifest = await (await fetch(`${base}/manifest.webmanifest`)).json();
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.short_name, 'Blake');

  const skip = new Set(['node_modules', 'data']);
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      if (skip.has(entry)) continue;
      const full = path.join(dir, entry);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(js|css|html|md|webmanifest)$/.test(entry)) files.push(full);
    }
  };
  walk(root);
  const combined = files.map((file) => readFileSync(file, 'utf8')).join('\n');
  assert.doesNotMatch(combined, /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  const surname = ['s', 'm', 'i', 't', 'h'].join('');
  assert.equal(combined.toLowerCase().includes(surname), false);
});
