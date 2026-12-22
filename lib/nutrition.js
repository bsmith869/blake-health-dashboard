import './quiet.js';

export const DISPLAY_NAME = 'Blake';

export const GOAL = Object.freeze({
  startDate: '2026-12-21',
  targetDate: '2027-03-01',
  startLbs: 178,
  goalLbs: 165,
});

export const TARGETS = Object.freeze({
  calories: Object.freeze({ target: 2150, min: 2100, max: 2200 }),
  protein: Object.freeze({ target: 185, min: 180, max: 190 }),
  carbs: Object.freeze({ target: 210, min: 200, max: 220 }),
  fat: Object.freeze({ target: 62, min: 60, max: 65 }),
  fiber: Object.freeze({ target: 33, min: 30, max: 35 }),
});

export const MEAL_TYPES = Object.freeze(['Breakfast', 'Lunch', 'Dinner', 'Snack', 'Other']);
export const WORKOUT_SOURCES = Object.freeze(['peloton', 'strava', 'other']);

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function round1(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 10) / 10;
}

export function parseISODate(iso) {
  const match = DATE_RE.exec(String(iso));
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utc = Date.UTC(year, month - 1, day);
  const dt = new Date(utc);
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) {
    return null;
  }
  return utc;
}

export function formatISODate(utcMs) {
  const dt = new Date(utcMs);
  const year = dt.getUTCFullYear();
  const month = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const day = String(dt.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function isISODate(value) {
  return parseISODate(value) != null;
}

export function daysBetween(startISO, endISO) {
  return Math.round((parseISODate(endISO) - parseISODate(startISO)) / 86400000);
}

export function addDays(iso, days) {
  return formatISODate(parseISODate(iso) + days * 86400000);
}

export function denverToday(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Denver',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const get = (type) => parts.find((part) => part.type === type).value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export function paceLbs(dateISO) {
  const total = daysBetween(GOAL.startDate, GOAL.targetDate);
  const elapsed = daysBetween(GOAL.startDate, dateISO);
  const clamped = Math.min(Math.max(elapsed, 0), total);
  return round1(GOAL.startLbs + ((GOAL.goalLbs - GOAL.startLbs) * clamped) / total);
}

export function totalsOf(meals) {
  const totals = { calories: 0, protein: 0, carbs: 0, fat: 0, fiber: 0 };
  for (const meal of meals) {
    totals.calories += Number(meal.calories) || 0;
    totals.protein += Number(meal.protein) || 0;
    totals.carbs += Number(meal.carbs) || 0;
    totals.fat += Number(meal.fat) || 0;
    totals.fiber += Number(meal.fiber) || 0;
  }
  for (const key of Object.keys(totals)) totals[key] = round1(totals[key]);
  return totals;
}

export function goalSnapshot(history, today) {
  const sorted = history
    .map((row) => ({ date: row.date, lbs: round1(row.lbs) }))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  let currentRow = null;
  for (let i = sorted.length - 1; i >= 0; i -= 1) {
    if (sorted[i].date <= today) {
      currentRow = sorted[i];
      break;
    }
  }
  const current = currentRow ? currentRow.lbs : null;
  const lbsLost = current == null ? 0 : round1(GOAL.startLbs - current);
  const expectedToday = paceLbs(today);
  const paceDelta = current == null ? null : round1(expectedToday - current);
  let paceLabel = 'No weigh-in yet';
  if (paceDelta != null) {
    if (paceDelta > 0.15) paceLabel = `${formatNumber(paceDelta)} lb ahead of pace`;
    else if (paceDelta < -0.15) paceLabel = `${formatNumber(Math.abs(paceDelta))} lb behind pace`;
    else paceLabel = 'On pace';
  }
  const daysTotal = daysBetween(GOAL.startDate, GOAL.targetDate);
  return {
    startLbs: GOAL.startLbs,
    startDate: GOAL.startDate,
    goalLbs: GOAL.goalLbs,
    targetDate: GOAL.targetDate,
    daysTotal,
    daysLeft: Math.max(0, daysBetween(today, GOAL.targetDate)),
    weeklyPace: round1((GOAL.startLbs - GOAL.goalLbs) / (daysTotal / 7)),
    current,
    currentDate: currentRow ? currentRow.date : null,
    lbsLost,
    expectedToday,
    paceDelta,
    paceLabel,
    history: sorted,
  };
}

export function formatNumber(value) {
  const rounded = round1(value);
  if (rounded == null) return '';
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

function macroEntry(consumed, spec) {
  return {
    consumed,
    target: spec.target,
    min: spec.min,
    max: spec.max,
  };
}

export function widgetPayload({ today, meals, history, updatedAt }) {
  const totals = totalsOf(meals);
  const goal = goalSnapshot(history, today);
  const calories = TARGETS.calories;
  return {
    name: DISPLAY_NAME,
    date: today,
    calories: {
      consumed: totals.calories,
      target: calories.target,
      remaining: round1(calories.target - totals.calories),
      min: calories.min,
      max: calories.max,
    },
    macros: {
      protein: macroEntry(totals.protein, TARGETS.protein),
      carbs: macroEntry(totals.carbs, TARGETS.carbs),
      fat: macroEntry(totals.fat, TARGETS.fat),
      fiber: macroEntry(totals.fiber, TARGETS.fiber),
    },
    weight: {
      current: goal.current,
      start: goal.startLbs,
      goal: goal.goalLbs,
      startDate: goal.startDate,
      targetDate: goal.targetDate,
      daysLeft: goal.daysLeft,
      history: goal.history,
    },
    updatedAt,
  };
}

export function targetsPayload() {
  return {
    calories: { ...TARGETS.calories },
    protein: { ...TARGETS.protein },
    carbs: { ...TARGETS.carbs },
    fat: { ...TARGETS.fat },
    fiber: { ...TARGETS.fiber },
  };
}
