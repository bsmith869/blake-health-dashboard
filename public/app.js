// Diary client. Date math matches lib/nutrition.js: UTC calendar days, Denver "today".

const SVG_NS = 'http://www.w3.org/2000/svg';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MEAL_ORDER = ['Breakfast', 'Lunch', 'Dinner', 'Snack', 'Other'];

const state = {
  today: null,
  date: null,
  view: 'diary',
  day: null,
  widget: null,
  script: '',
  error: '',
  widgetError: '',
  scriptError: '',
  strava: null,
  stravaBanner: null,
  stravaBusy: false,
};

let loadToken = 0;
let bound = false;
let toastTimer = 0;
let confirmHandler = null;

const sheet = document.getElementById('sheet');

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value == null) continue;
    if (key === 'class') node.className = value;
    else node.setAttribute(key, String(value));
  }
  for (const child of [].concat(children).flat()) {
    if (child == null || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

function svg(tag, attrs = {}, children = []) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value != null) node.setAttribute(key, String(value));
  }
  for (const child of [].concat(children).flat()) {
    if (child == null || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

function round1(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 10) / 10;
}

function fmt(value) {
  const rounded = round1(value);
  if (rounded == null) return '—';
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

function fmtKcal(value) {
  const rounded = round1(value);
  if (rounded == null) return '—';
  const negative = rounded < 0;
  const abs = Math.abs(rounded);
  const [whole, dec] = (Number.isInteger(abs) ? String(abs) : abs.toFixed(1)).split('.');
  return `${negative ? '-' : ''}${Number(whole).toLocaleString('en-US')}${dec ? `.${dec}` : ''}`;
}

function fmtLbs(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  return n.toFixed(1);
}

function parseISO(iso) {
  const [year, month, day] = iso.split('-').map(Number);
  return Date.UTC(year, month - 1, day);
}

function formatISO(utcMs) {
  const date = new Date(utcMs);
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function daysBetween(start, end) {
  return Math.round((parseISO(end) - parseISO(start)) / 86400000);
}

function addDays(iso, days) {
  return formatISO(parseISO(iso) + days * 86400000);
}

function formatShort(iso) {
  const [, month, day] = iso.split('-').map(Number);
  return `${MONTHS[month - 1]} ${day}`;
}

function formatLong(iso) {
  const [year, month, day] = iso.split('-').map(Number);
  return new Intl.DateTimeFormat('en-US', {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(year, month - 1, day)));
}

function denverHour(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Denver',
    hour: 'numeric',
    hourCycle: 'h23',
  }).formatToParts(now);
  return Number(parts.find((part) => part.type === 'hour').value);
}

function defaultMealType() {
  const hour = denverHour();
  if (hour < 11) return 'Breakfast';
  if (hour < 15) return 'Lunch';
  if (hour < 17) return 'Snack';
  return 'Dinner';
}

async function api(path, options = {}) {
  const opts = { ...options };
  if (opts.body) opts.headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  const response = await fetch(path, opts);
  if (response.status === 204) return null;
  const text = await response.text();
  let body = null;
  if (text) {
    try { body = JSON.parse(text); } catch { body = { error: text }; }
  }
  if (!response.ok) {
    throw new Error((body && body.error) || `Request failed (${response.status})`);
  }
  return body;
}

function toast(message) {
  const node = document.getElementById('toast');
  node.textContent = message;
  node.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.remove('show'), 1800);
}

function announce(message) {
  document.getElementById('live').textContent = message;
}

async function copyText(text, message) {
  if (!text) {
    toast('Nothing to copy yet');
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.left = '-9999px';
    document.body.append(area);
    area.select();
    document.execCommand('copy');
    area.remove();
  }
  toast(message);
}

function calorieState(consumed, spec) {
  const remaining = round1(spec.target - consumed);
  const over = remaining < 0;
  let tone = 'ok';
  let label = 'Room to eat';
  let color = '#3DDC97';
  if (consumed > spec.max) {
    tone = 'over';
    label = 'Over the band';
    color = '#FF4D55';
  } else if (consumed > spec.target) {
    tone = 'near';
    label = 'Above target';
    color = '#FF8B6B';
  } else if (consumed >= spec.min || consumed >= spec.target * 0.9) {
    tone = 'near';
    label = consumed >= spec.min ? 'In the band' : 'Approaching target';
    color = '#FFC857';
  }
  return {
    tone,
    label,
    color,
    caption: over ? 'kcal over' : 'kcal left',
    value: fmtKcal(Math.abs(remaining)),
  };
}

function macroColor(key, consumed, spec) {
  if (key === 'protein') return '#3EC6E0';
  if (key === 'fiber') return '#3DDC97';
  if (key === 'carbs') return consumed >= spec.min && consumed <= spec.max ? '#8FCE6B' : '#E6B325';
  if (consumed >= spec.target * 0.85 || consumed > spec.max) return '#FF4D55';
  return '#FF8B6B';
}

function macroStatus(key, consumed, spec) {
  const remaining = round1(spec.target - consumed);
  if (consumed > spec.max) return { text: `${fmt(round1(consumed - spec.max))} g over max`, tone: 'over' };
  if (key === 'fat' && consumed >= spec.target * 0.85 && consumed < spec.min) {
    return { text: `${fmt(remaining)} g left · near limit`, tone: 'near' };
  }
  if (consumed >= spec.min && consumed <= spec.max) return { text: 'in range', tone: 'good' };
  if (remaining >= 0) return { text: `${fmt(remaining)} g left`, tone: 'left' };
  return { text: `${fmt(Math.abs(remaining))} g over`, tone: 'over' };
}

function remainingPhrase(macro, noun) {
  const spec = { target: macro.target, min: macro.min ?? macro.target, max: macro.max ?? macro.target };
  const status = macroStatus(noun === 'fat' ? 'fat' : noun, macro.consumed, spec);
  if (noun === 'protein' || noun === 'fiber') {
    const diff = round1(macro.target - macro.consumed);
    if (diff >= 0) return `${fmt(diff)}g ${noun} left`;
    return `${fmt(Math.abs(diff))}g ${noun} over`;
  }
  return status.text;
}

function paceOn(date, goal) {
  const total = Math.max(1, daysBetween(goal.startDate, goal.targetDate));
  const elapsed = Math.min(Math.max(daysBetween(goal.startDate, date), 0), total);
  return round1(goal.startLbs + ((goal.goalLbs - goal.startLbs) * elapsed) / total);
}

function widgetPace(weight, date) {
  if (weight.current == null || !weight.startDate || !weight.targetDate) return 'Log a weigh-in';
  const total = Math.max(1, daysBetween(weight.startDate, weight.targetDate));
  const elapsed = Math.min(Math.max(daysBetween(weight.startDate, date), 0), total);
  const expected = Number(weight.start) + ((Number(weight.goal) - Number(weight.start)) * elapsed) / total;
  const delta = expected - Number(weight.current);
  let pace = 'On pace';
  if (delta > 0.15) pace = `${fmt(delta)} lb ahead`;
  else if (delta < -0.15) pace = `${fmt(Math.abs(delta))} lb behind`;
  return `${pace} · ${fmtLbs(weight.goal)} goal`;
}

function ringNode({ size, consumed, target, color, value, caption, testId }) {
  const radius = 52;
  const circ = 2 * Math.PI * radius;
  const pct = target > 0 ? Math.max(0, Math.min(consumed / target, 1)) : 0;
  const wrap = el('div', { class: 'ring-wrap', role: 'img' });
  wrap.style.setProperty('--size', `${size}px`);
  wrap.style.setProperty('--ring', color);
  wrap.setAttribute('aria-label', `${value} ${caption}. ${fmtKcal(consumed)} of ${fmtKcal(target)} kilocalories.`);
  const progress = svg('circle', {
    cx: 60,
    cy: 60,
    r: radius,
    class: 'ring-value',
    transform: 'rotate(-90 60 60)',
  });
  progress.style.setProperty('--circ', String(circ));
  progress.style.setProperty('--offset', String(circ));
  progress.dataset.offset = String((1 - pct) * circ);
  progress.dataset.empty = String(circ);
  wrap.append(
    svg('svg', { viewBox: '0 0 120 120', 'aria-hidden': 'true' }, [
      svg('circle', { cx: 60, cy: 60, r: radius, class: 'ring-track' }),
      progress,
    ]),
    el('div', { class: 'ring-label' }, [
      el('strong', testId ? { 'data-testid': testId } : {}, value),
      el('span', {}, caption),
    ]),
  );
  return wrap;
}

function macroBlock(key, label, consumed, spec, { priority = false, testId = '' } = {}) {
  const color = macroColor(key, consumed, spec);
  const status = macroStatus(key, consumed, spec);
  const scale = Math.max(spec.max, spec.target, consumed, 1);
  const fillPct = Math.min(100, (consumed / scale) * 100);
  const bandLeft = (spec.min / scale) * 100;
  const bandWidth = ((spec.max - spec.min) / scale) * 100;
  const tick = (spec.target / scale) * 100;
  const bar = el('div', { class: 'bar' });
  bar.style.setProperty('--bar', color);
  const band = el('span', { class: 'band' });
  band.style.left = `${bandLeft}%`;
  band.style.width = `${Math.max(0, bandWidth)}%`;
  const fill = el('span', { class: 'fill' });
  fill.dataset.fill = `${fillPct}%`;
  const mark = el('i', { class: 'tick' });
  mark.style.left = `${tick}%`;
  bar.append(band, fill, mark);
  const row = el('div', {
    class: 'macro',
    role: 'meter',
    'aria-valuemin': '0',
    'aria-valuemax': String(spec.target),
    'aria-valuenow': String(consumed),
    'aria-label': `${label} ${fmt(consumed)} of ${fmt(spec.target)} grams, ${status.text}`,
  }, [
    el('div', { class: 'macro-top' }, [
      el('span', { class: 'macro-name' }, [label, priority ? el('span', { class: 'tag' }, 'Priority') : null]),
      el('span', { class: 'macro-value' }, `${fmt(consumed)} / ${fmt(spec.target)} g`),
    ]),
    bar,
    el('div', { class: 'macro-foot' }, [
      el('span', { class: `status tone-${status.tone}` }, status.text),
    ]),
  ]);
  if (testId) row.setAttribute('data-testid', testId);
  return row;
}

function animateMeters(root) {
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  root.querySelectorAll('[data-fill]').forEach((node) => {
    if (reduce) node.style.width = node.dataset.fill;
    else requestAnimationFrame(() => { node.style.width = node.dataset.fill; });
  });
  root.querySelectorAll('[data-offset]').forEach((node) => {
    if (reduce) node.style.setProperty('--offset', node.dataset.offset);
    else requestAnimationFrame(() => node.style.setProperty('--offset', node.dataset.offset));
  });
}

function mountChart(container, model, options = {}) {
  if (!model.startDate || !model.targetDate) {
    container.replaceChildren(el('p', { class: 'hint' }, 'Weight plan is unavailable.'));
    return;
  }
  const compact = !!options.compact;
  const width = compact ? 300 : 360;
  const height = compact ? 78 : 214;
  const pad = compact ? { l: 8, r: 8, t: 10, b: 8 } : { l: 38, r: 10, t: 12, b: 26 };
  const plotW = width - pad.l - pad.r;
  const plotH = height - pad.t - pad.b;
  const total = Math.max(1, daysBetween(model.startDate, model.targetDate));
  const values = [model.startLbs, model.goalLbs, ...model.history.map((row) => Number(row.lbs))];
  const span = Math.max(5, Math.max(...values) - Math.min(...values));
  const raw = span / 3;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const err = raw / pow;
  const nice = err >= 7.5 ? 10 : err >= 3.5 ? 5 : err >= 1.5 ? 2 : 1;
  const step = nice * pow;
  let minV = Math.floor((Math.min(...values) - step * 0.35) / step) * step;
  let maxV = Math.ceil((Math.max(...values) + step * 0.35) / step) * step;
  if (!(maxV > minV)) {
    minV -= step;
    maxV += step;
  }
  const xFor = (iso) => pad.l + Math.max(0, Math.min(1, daysBetween(model.startDate, iso) / total)) * plotW;
  const yFor = (lbs) => pad.t + (1 - (lbs - minV) / (maxV - minV)) * plotH;
  const dateAtX = (x) => {
    const t = Math.max(0, Math.min(1, (x - pad.l) / plotW));
    return {
      date: addDays(model.startDate, Math.round(t * total)),
      lbs: round1(model.startLbs + (model.goalLbs - model.startLbs) * t),
    };
  };

  const chart = svg('svg', {
    viewBox: `0 0 ${width} ${height}`,
    role: 'group',
    'aria-label': `Weight from ${fmtLbs(model.startLbs)} pounds on ${formatShort(model.startDate)} toward ${fmtLbs(model.goalLbs)} on ${formatShort(model.targetDate)}`,
  });

  if (!compact) {
    for (let value = minV; value <= maxV + step * 0.01; value += step) {
      const y = yFor(value);
      const label = Math.abs(value - Math.round(value)) < 0.05 ? String(Math.round(value)) : value.toFixed(1);
      chart.append(
        svg('line', { x1: pad.l, x2: width - pad.r, y1: y, y2: y, stroke: 'rgba(255,255,255,0.06)' }),
        svg('text', { x: pad.l - 6, y: y + 3, 'text-anchor': 'end', 'font-size': 10 }, [label]),
      );
    }
    const ticks = [model.startDate];
    for (let day = 21; day < total - 10; day += 21) ticks.push(addDays(model.startDate, day));
    if (ticks[ticks.length - 1] !== model.targetDate) ticks.push(model.targetDate);
    ticks.forEach((iso, index) => {
      const anchor = index === 0 ? 'start' : index === ticks.length - 1 ? 'end' : 'middle';
      chart.append(svg('text', { x: xFor(iso), y: height - 6, 'text-anchor': anchor, 'font-size': 10 }, [formatShort(iso)]));
    });
  }

  chart.append(svg('line', {
    x1: xFor(model.startDate),
    y1: yFor(model.startLbs),
    x2: xFor(model.targetDate),
    y2: yFor(model.goalLbs),
    stroke: '#7d8794',
    'stroke-width': compact ? 1.5 : 1.75,
    'stroke-dasharray': '4 4',
  }));

  if (model.history.length >= 2) {
    chart.append(svg('polyline', {
      points: model.history.map((row) => `${xFor(row.date)},${yFor(row.lbs)}`).join(' '),
      fill: 'none',
      stroke: '#3ec6e0',
      'stroke-width': compact ? 2 : 2.4,
      'stroke-linejoin': 'round',
      'stroke-linecap': 'round',
    }));
  }

  if (!compact && options.selectedDate) {
    const x = xFor(options.selectedDate);
    chart.append(svg('line', {
      x1: x,
      x2: x,
      y1: pad.t,
      y2: pad.t + plotH,
      stroke: 'rgba(255,200,87,0.45)',
      'stroke-width': 1,
    }));
  }

  for (const row of model.history) {
    const selected = row.date === options.selectedDate;
    const dot = svg('circle', {
      cx: xFor(row.date),
      cy: yFor(row.lbs),
      r: selected && !compact ? 5.6 : 4,
      fill: '#3ec6e0',
      stroke: '#12161c',
      'stroke-width': 2,
      tabindex: compact ? null : '0',
      role: compact ? null : 'button',
      'aria-label': compact ? null : `Weigh-in ${formatShort(row.date)}, ${fmtLbs(row.lbs)} pounds`,
    });
    if (!compact && options.onSelect) {
      dot.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          options.onSelect(row.date);
        }
      });
    }
    chart.append(dot);
  }

  const hover = svg('line', { stroke: 'rgba(255,255,255,0.5)', 'stroke-width': 1, visibility: 'hidden' });
  chart.append(hover);
  const tip = el('div', { class: 'tip' });
  tip.hidden = true;
  container.replaceChildren(chart);
  if (!compact && options.interactive !== false) container.append(tip);
  if (options.testId) container.setAttribute('data-testid', options.testId);
  if (compact || options.interactive === false) return;

  const hitOf = (event) => {
    const rect = chart.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const x = ((event.clientX - rect.left) / rect.width) * width;
    const y = ((event.clientY - rect.top) / rect.height) * height;
    if (x < pad.l || x > width - pad.r) return null;
    const threshold = 16 / (rect.width / width);
    let nearest = null;
    let best = threshold;
    for (const row of model.history) {
      const dist = Math.hypot(xFor(row.date) - x, yFor(row.lbs) - y);
      if (dist < best) {
        nearest = row;
        best = dist;
      }
    }
    return { x, y, rect, nearest, pace: dateAtX(x) };
  };

  const show = (event) => {
    const hit = hitOf(event);
    container._hit = hit && hit.nearest;
    if (!hit) {
      tip.hidden = true;
      hover.setAttribute('visibility', 'hidden');
      return;
    }
    hover.setAttribute('x1', String(hit.x));
    hover.setAttribute('x2', String(hit.x));
    hover.setAttribute('y1', String(pad.t));
    hover.setAttribute('y2', String(pad.t + plotH));
    hover.setAttribute('visibility', 'visible');
    tip.hidden = false;
    tip.replaceChildren(
      el('strong', {}, hit.nearest ? `${formatShort(hit.nearest.date)} weigh-in` : formatShort(hit.pace.date)),
      el('span', {}, hit.nearest ? `${fmtLbs(hit.nearest.lbs)} lb · pace ${fmtLbs(hit.pace.lbs)}` : `Pace ${fmtLbs(hit.pace.lbs)} lb`),
    );
    tip.style.left = `${Math.min(hit.rect.width - 150, Math.max(8, (hit.x / width) * hit.rect.width + 10))}px`;
    tip.style.top = `${Math.max(8, (hit.y / height) * hit.rect.height - 52)}px`;
  };

  container.addEventListener('pointermove', show);
  container.addEventListener('pointerdown', show);
  container.addEventListener('pointerleave', () => {
    tip.hidden = true;
    hover.setAttribute('visibility', 'hidden');
    container._hit = null;
  });
  container.addEventListener('click', () => {
    if (container._hit && options.onSelect) options.onSelect(container._hit.date);
  });
}

function groupMeals(meals) {
  const buckets = new Map(MEAL_ORDER.map((type) => [type, []]));
  for (const meal of meals) {
    const key = buckets.has(meal.mealType) ? meal.mealType : 'Other';
    buckets.get(key).push(meal);
  }
  return MEAL_ORDER.filter((type) => buckets.get(type).length).map((type) => ({
    type,
    meals: buckets.get(type),
    calories: round1(buckets.get(type).reduce((sum, meal) => sum + Number(meal.calories), 0)),
  }));
}

function sourceLabel(source) {
  if (source === 'strava') return 'Strava';
  if (source === 'other') return 'Other';
  return 'Peloton';
}

function workoutLine(workout) {
  const parts = [];
  if (workout.sportType) parts.push(sportLabel(workout.sportType));
  if (workout.calories != null) parts.push(`${fmtKcal(workout.calories)} kcal`);
  if (workout.durationMin != null) parts.push(`${fmt(workout.durationMin)} min`);
  if (workout.outputKj != null) parts.push(`${fmt(workout.outputKj)} kJ`);
  return parts.length ? parts.join(' · ') : 'Add Strava or Peloton calories, duration, and output';
}


function sportLabel(sport) {
  return String(sport || '').replace(/([a-z])([A-Z])/g, '$1 $2');
}

function stravaWhen(iso) {
  if (!iso) return 'Not synced yet';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Not synced yet';
  return 'Last synced ' + date.toLocaleString('en-US', { timeZone: 'America/Denver', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' MT';
}

function stravaDateLabel(workout) {
  const parts = [];
  if (workout.date) parts.push(formatShort(workout.date));
  const time = String(workout.startTime || '').slice(11, 16);
  if (/^\d{2}:\d{2}$/.test(time)) {
    const hour = Number(time.slice(0, 2));
    parts.push(((hour + 11) % 12) + 1 + ':' + time.slice(3) + ' ' + (hour < 12 ? 'AM' : 'PM'));
  }
  return parts.join(' · ');
}

function stravaRow(workout, showDate) {
  const stats = [];
  if (workout.durationMin != null) stats.push(fmt(workout.durationMin) + ' min');
  if (workout.calories != null) stats.push(fmtKcal(workout.calories) + ' kcal');
  if (workout.outputKj != null) stats.push(fmt(workout.outputKj) + ' kJ');
  if (workout.distanceM) stats.push((workout.distanceM / 1609.344).toFixed(1) + ' mi');
  const when = stravaDateLabel(showDate ? workout : { startTime: workout.startTime });
  const line = [when, stats.join(' · ') || 'No stats yet'].filter(Boolean).join(' · ');
  return el('article', { class: 'workout strava-row', 'data-testid': 'strava-workout' }, [
    el('div', { class: 'meal-top' }, [
      el('div', { class: 'meal-name' }, workout.name),
      el('span', { class: 'source strava-sport' }, sportLabel(workout.sportType) || 'Workout'),
    ]),
    el('p', {}, line),
  ]);
}

function stravaCard() {
  const status = state.strava;
  const card = el('article', { class: 'card strava-card', 'data-testid': 'strava-card' });
  const head = el('div', { class: 'card-head' }, [el('h2', {}, 'Workouts & Strava')]);
  card.append(head);
  if (state.stravaBanner) {
    card.append(el('div', { class: 'strava-banner ' + state.stravaBanner.tone, role: 'status', 'data-testid': 'strava-banner' }, state.stravaBanner.text));
  }
  if (!status) {
    card.append(el('p', { class: 'empty-copy' }, 'Checking Strava…'));
    return card;
  }
  if (!status.connected) {
    const connect = el('a', {
      class: 'btn strava-connect' + (status.configured ? '' : ' disabled'),
      href: status.configured ? '/api/strava/connect' : null,
      'aria-disabled': status.configured ? null : 'true',
      'data-testid': 'connect-strava',
    }, [
      el('span', { class: 'strava-mark', 'aria-hidden': 'true' }, '▲'),
      'Connect Strava',
    ]);
    head.append(el('span', { class: 'chip' }, 'Not connected'));
    card.append(
      el('p', { class: 'empty-copy' }, 'Sync Peloton and Strava workouts automatically. Peloton posts rides, runs, and strength sessions to Strava.'),
      el('div', { class: 'strava-actions' }, [connect]),
    );
    if (!status.configured) {
      card.append(el('p', { class: 'hint strava-note' }, 'Add your Strava Client ID & Secret to enable one-tap connect.'));
    }
  } else {
    head.append(el('span', { class: 'chip ok' }, status.athleteName ? 'Connected · ' + status.athleteName : 'Connected'));
    card.append(el('p', { class: 'strava-sync-line' }, stravaWhen(status.lastSyncedAt)));
    card.append(el('div', { class: 'strava-actions' }, [
      el('button', { type: 'button', class: 'btn strava-connect', 'data-action': 'strava-sync', disabled: state.stravaBusy ? '' : null, 'data-testid': 'strava-sync' }, state.stravaBusy ? 'Syncing…' : 'Sync now'),
      el('button', { type: 'button', class: 'row-btn', 'data-action': 'strava-disconnect' }, 'Disconnect'),
    ]));
    if (status.lastError) card.append(el('p', { class: 'hint' }, 'The last Strava sync did not finish. Try Sync now.'));
    if (!status.hasEnvRefreshToken) {
      card.append(el('p', { class: 'hint strava-note' }, 'To stay connected after a Render restart, save the Strava refresh token as STRAVA_REFRESH_TOKEN on Render.'));
    }
    const today = status.todayWorkouts || [];
    const recent = (status.recentWorkouts || []).filter((workout) => !today.some((item) => item.id === workout.id));
    card.append(el('p', { class: 'eyebrow strava-sub' }, 'Today from Strava'));
    if (!today.length) card.append(el('p', { class: 'empty-copy' }, 'No Strava workouts yet today.'));
    for (const workout of today) card.append(stravaRow(workout, false));
    if (recent.length) {
      card.append(el('p', { class: 'eyebrow strava-sub' }, 'Recent'));
      for (const workout of recent.slice(0, 8)) card.append(stravaRow(workout, true));
    }
  }
  const summary = status.today;
  if (summary && summary.count > 0) {
    const bits = [summary.count + (summary.count === 1 ? ' workout today' : ' workouts today')];
    if (summary.minutes > 0) bits.push(fmt(summary.minutes) + ' min');
    if (summary.activeCalories > 0) bits.push(fmtKcal(summary.activeCalories) + ' kcal');
    card.append(el('p', { class: 'strava-total' }, bits.join(' · ')));
  }
  return card;
}

async function loadStrava() {
  try {
    state.strava = await api('/api/strava/status');
  } catch (error) {
    state.strava = null;
  }
}

async function syncStravaNow() {
  if (state.stravaBusy) return;
  state.stravaBusy = true;
  renderDiary();
  try {
    await api('/api/strava/sync', { method: 'POST' });
    state.stravaBanner = { tone: 'ok', text: 'Strava workouts synced.' };
    toast('Strava synced');
  } catch (error) {
    state.stravaBanner = { tone: 'bad', text: error.message || 'Strava sync failed.' };
  }
  state.stravaBusy = false;
  await loadStrava();
  await reload();
}

function readStravaBanner() {
  const params = new URLSearchParams(location.search);
  const flag = params.get('strava');
  if (!flag) return;
  if (flag === 'connected') state.stravaBanner = { tone: 'ok', text: 'Strava connected. Your workouts are syncing.' };
  else if (flag === 'unconfigured') state.stravaBanner = { tone: 'bad', text: 'Add your Strava Client ID & Secret to enable one-tap connect.' };
  else state.stravaBanner = { tone: 'bad', text: 'Strava connection did not finish. Try Connect Strava again.' };
  params.delete('strava');
  const search = params.toString();
  history.replaceState(null, '', location.pathname + (search ? '?' + search : '') + location.hash);
  if (state.stravaBanner.tone === 'ok') setTimeout(() => { state.stravaBanner = null; renderDiary(); }, 8000);
}

function renderDiary() {
  const root = document.getElementById('diary-root');
  if (state.error && !state.day) {
    const banner = el('div', { class: 'banner', role: 'alert' }, [
      state.error,
      el('button', { type: 'button', class: 'btn', id: 'retry' }, 'Try again'),
    ]);
    banner.querySelector('#retry').addEventListener('click', () => { init(); });
    root.replaceChildren(banner);
    return;
  }
  if (!state.day) {
    root.replaceChildren(el('p', { class: 'lede' }, 'Loading diary…'));
    return;
  }
  const day = state.day;
  const goal = day.goal;
  const calorieSpec = day.targets.calories;
  const cal = calorieState(day.totals.calories, calorieSpec);
  const summary = el('article', { class: 'card summary' }, [
    el('div', { class: 'summary-top' }, [
      ringNode({
        size: 156,
        consumed: day.totals.calories,
        target: calorieSpec.target,
        color: cal.color,
        value: cal.value,
        caption: cal.caption,
        testId: 'remaining',
      }),
      el('div', {}, [
        el('p', { class: 'eaten' }, [fmtKcal(day.totals.calories), el('small', {}, 'eaten')]),
        el('p', { class: 'target-line' }, `Target ${fmtKcal(calorieSpec.target)} · band ${fmtKcal(calorieSpec.min)} to ${fmtKcal(calorieSpec.max)}`),
        el('span', { class: `chip ${cal.tone}` }, cal.label),
      ]),
    ]),
    el('div', { class: 'macros' }, [
      macroBlock('protein', 'Protein', day.totals.protein, day.targets.protein, { priority: true, testId: 'macro-protein' }),
      macroBlock('carbs', 'Carbs', day.totals.carbs, day.targets.carbs, { testId: 'macro-carbs' }),
      macroBlock('fat', 'Fat', day.totals.fat, day.targets.fat, { testId: 'macro-fat' }),
      macroBlock('fiber', 'Fiber', day.totals.fiber, day.targets.fiber, { testId: 'macro-fiber' }),
    ]),
  ]);
  summary.style.setProperty('--ring', cal.color);

  const lostLabel = goal.lbsLost < 0 ? 'Gained' : 'Lost';
  const chartHost = el('div', { class: 'chart-wrap' });
  const weightCard = el('article', { class: 'card weight-card' }, [
    el('div', { class: 'card-head' }, [
      el('h2', {}, 'Weight'),
      el('button', { type: 'button', class: 'btn primary', 'data-action': 'add-weight' }, 'Log weigh-in'),
    ]),
    el('div', { class: 'stats' }, [
      el('div', { class: 'stat' }, [el('span', {}, 'Now'), el('strong', { 'data-testid': 'weight-current' }, fmtLbs(goal.current))]),
      el('div', { class: 'stat' }, [el('span', {}, lostLabel), el('strong', { 'data-testid': 'weight-lost' }, fmtLbs(Math.abs(goal.lbsLost || 0)))]),
      el('div', { class: 'stat' }, [el('span', {}, 'Goal'), el('strong', {}, fmtLbs(goal.goalLbs))]),
      el('div', { class: 'stat' }, [el('span', {}, 'Days'), el('strong', { 'data-testid': 'weight-days' }, String(goal.daysLeft))]),
    ]),
    el('p', { class: 'pace', 'data-testid': 'pace-label' }, `${goal.paceLabel} · ${fmt(goal.weeklyPace)} lb/week`),
    state.date !== state.today ? el('p', { class: 'hint' }, `Selected day pace ${fmtLbs(paceOn(state.date, goal))} lb`) : null,
    chartHost,
    el('div', { class: 'legend' }, [
      el('span', {}, [el('i', { class: 'target' }), 'Target pace']),
      el('span', {}, [el('i', { class: 'actual' }), 'Weigh-ins']),
    ]),
    el('p', { class: 'hint' }, 'Tap a weigh-in to open that day. The line runs from 178.0 lb on Dec 21 to 165.0 lb on Mar 1.'),
    weighInTable(goal.history),
  ]);

  const groups = groupMeals(day.meals);
  const log = el('article', { class: 'card log-card' }, [
    el('div', { class: 'card-head' }, [
      el('h2', {}, 'Food'),
      el('button', { type: 'button', class: 'btn primary', 'data-action': 'add-meal' }, 'Add meal'),
    ]),
    el('p', { class: 'day-total' }, `${fmtKcal(day.totals.calories)} kcal · P ${fmt(day.totals.protein)} · C ${fmt(day.totals.carbs)} · F ${fmt(day.totals.fat)} · Fi ${fmt(day.totals.fiber)}`),
    groups.length ? null : el('div', { class: 'empty' }, [
      el('p', { class: 'empty-title' }, 'Nothing logged'),
      el('p', { class: 'empty-copy' }, 'Add a meal to see calories and macros for this day.'),
    ]),
    ...groups.map((group) => el('section', {}, [
      el('div', { class: 'group-head' }, [group.type, el('span', {}, fmtKcal(group.calories))]),
      ...group.meals.map((meal) => el('article', { class: 'meal', 'data-testid': 'meal', 'data-id': String(meal.id) }, [
        el('div', { class: 'meal-top' }, [
          el('div', { class: 'meal-name' }, meal.name),
          el('div', { class: 'meal-kcal' }, fmtKcal(meal.calories)),
        ]),
        el('div', { class: 'meal-meta' }, [
          el('span', { class: 'pill p' }, `P ${fmt(meal.protein)}`),
          el('span', { class: 'pill c' }, `C ${fmt(meal.carbs)}`),
          el('span', { class: 'pill f' }, `F ${fmt(meal.fat)}`),
          el('span', { class: 'pill fi' }, `Fi ${fmt(meal.fiber)}`),
          el('span', { class: 'spacer' }),
          el('button', { type: 'button', class: 'row-btn', 'data-action': 'edit-meal', 'data-id': String(meal.id) }, 'Edit'),
          el('button', { type: 'button', class: 'row-btn danger', 'data-action': 'delete-meal', 'data-id': String(meal.id) }, 'Delete'),
        ]),
      ])),
    ])),
  ]);

  const workouts = el('article', { class: 'card workout-card' }, [
    el('div', { class: 'card-head' }, [
      el('h2', {}, 'Workouts'),
      el('button', { type: 'button', class: 'btn', 'data-action': 'add-workout' }, 'Log workout'),
    ]),
    day.workouts.length ? null : el('p', { class: 'empty-copy' }, 'No workout logged for this day.'),
    ...day.workouts.map((workout) => el('article', { class: 'workout', 'data-testid': 'workout', 'data-id': String(workout.id) }, [
      el('div', { class: 'meal-top' }, [
        el('div', { class: 'meal-name' }, workout.name),
        el('span', { class: 'source' }, sourceLabel(workout.source)),
      ]),
      el('p', {}, workoutLine(workout)),
      workout.notes ? el('p', {}, workout.notes) : null,
      el('div', { class: 'meal-meta' }, [
        el('button', { type: 'button', class: 'row-btn', 'data-action': 'edit-workout', 'data-id': String(workout.id) }, 'Edit'),
        el('button', { type: 'button', class: 'row-btn danger', 'data-action': 'delete-workout', 'data-id': String(workout.id) }, 'Delete'),
      ]),
    ])),
    el('p', { class: 'hint' }, 'Workout calories stay out of the food target.'),
  ]);

  const nodes = [];
  if (state.error) nodes.push(el('div', { class: 'banner', role: 'alert' }, state.error));
  nodes.push(summary, weightCard, log, workouts, stravaCard());
  root.replaceChildren(...nodes);
  mountChart(chartHost, {
    startLbs: goal.startLbs,
    goalLbs: goal.goalLbs,
    startDate: goal.startDate,
    targetDate: goal.targetDate,
    history: goal.history || [],
  }, {
    selectedDate: state.date,
    testId: 'chart',
    onSelect: (date) => setDate(date),
  });
  animateMeters(root);
}

function weighInTable(history) {
  const table = el('table', { class: 'sr-only' }, [
    el('caption', {}, 'Weigh-ins'),
    el('tbody', {}, history.map((row) => el('tr', {}, [
      el('td', {}, row.date),
      el('td', {}, `${fmtLbs(row.lbs)} pounds`),
    ]))),
  ]);
  return table;
}

function previewWidget(family, data) {
  if (!data) return el('div', { class: `ios-widget ${family}` }, [el('p', {}, 'Widget data is unavailable.')]);
  const spec = {
    target: data.calories.target,
    min: data.calories.min ?? data.calories.target,
    max: data.calories.max ?? data.calories.target,
  };
  const cal = calorieState(data.calories.consumed, spec);
  const ring = ringNode({
    size: family === 'large' ? 112 : 104,
    consumed: data.calories.consumed,
    target: data.calories.target,
    color: cal.color,
    value: cal.value,
    caption: cal.caption,
    testId: family === 'medium' ? 'preview-remaining' : '',
  });
  const bars = el('div', { class: 'w-bars' });
  for (const key of ['protein', 'carbs', 'fat', 'fiber']) {
    const macro = data.macros[key];
    const color = macroColor(key, macro.consumed, {
      target: macro.target,
      min: macro.min ?? macro.target,
      max: macro.max ?? macro.target,
    });
    const pct = macro.target > 0 ? Math.min(100, (macro.consumed / macro.target) * 100) : 0;
    const bar = el('div', { class: 'bar' });
    bar.style.setProperty('--bar', color);
    const fill = el('span', { class: 'fill' });
    fill.dataset.fill = `${pct}%`;
    bar.append(fill);
    bars.append(el('div', { class: 'w-macro' }, [
      el('div', { class: 'w-head' }, [
        el('b', {}, key[0].toUpperCase() + key.slice(1)),
        el('span', {}, `${fmt(macro.consumed)}/${fmt(macro.target)}`),
      ]),
      bar,
    ]));
  }
  const head = el('div', { class: 'w-head' }, [
    el('p', { class: 'w-kicker' }, (data.name || 'Blake').toUpperCase()),
    el('p', { class: 'w-kicker' }, formatShort(data.date).toUpperCase()),
  ]);
  const top = el('div', { class: family === 'large' ? 'w-large-top' : 'w-medium' }, [
    el('div', {}, [head, ring]),
    bars,
  ]);
  const root = el('div', { class: `ios-widget ${family}` }, [top]);
  if (family === 'large') {
    const weight = data.weight;
    const shown = weight.current == null ? weight.start : weight.current;
    const chartHost = el('div', { class: 'mini-chart chart-wrap' });
    root.append(
      el('div', { class: 'w-split' }, [
        el('div', {}, [
          el('p', { class: 'w-kicker' }, 'WEIGHT'),
          el('p', { class: 'w-lbs' }, fmtLbs(shown)),
        ]),
        el('p', { class: 'w-days' }, [String(weight.daysLeft), el('small', {}, 'days left')]),
      ]),
      el('p', { class: 'w-sub' }, widgetPace(weight, data.date)),
      chartHost,
      el('div', { class: 'w-call' }, [
        el('div', { class: 'w-pill' }, remainingPhrase(data.macros.protein, 'protein')),
        el('div', { class: 'w-pill fiber' }, remainingPhrase(data.macros.fiber, 'fiber')),
      ]),
    );
    mountChart(chartHost, {
      startLbs: weight.start,
      goalLbs: weight.goal,
      startDate: weight.startDate,
      targetDate: weight.targetDate,
      history: weight.history || [],
    }, { compact: true, interactive: false });
  }
  return root;
}

function renderWidget() {
  const origin = location.origin;
  document.getElementById('dash-url').textContent = `${origin}/`;
  document.getElementById('api-url').textContent = `${origin}/api/widget`;
  document.getElementById('api-link').href = '/api/widget';
  const code = document.getElementById('script-code');
  const scriptText = state.scriptError || state.script || 'Loading script…';
  if (code.textContent !== scriptText) code.textContent = scriptText;
  const medium = document.getElementById('preview-medium');
  const large = document.getElementById('preview-large');
  if (state.widgetError) {
    const message = el('p', { class: 'empty-copy' }, state.widgetError);
    medium.replaceChildren(message);
    large.replaceChildren(message.cloneNode(true));
    return;
  }
  medium.replaceChildren(previewWidget('medium', state.widget));
  large.replaceChildren(previewWidget('large', state.widget));
  animateMeters(document.getElementById('view-widget'));
}

function renderDate() {
  if (!state.date) return;
  document.getElementById('date-label').textContent = formatLong(state.date);
  document.getElementById('date-input').value = state.date;
  const jump = document.getElementById('jump-today');
  const isToday = state.date === state.today;
  jump.textContent = isToday ? 'Today · Denver' : 'Back to today';
  jump.disabled = isToday;
}

function applyView() {
  const widget = state.view === 'widget';
  document.getElementById('view-diary').hidden = widget;
  document.getElementById('view-widget').hidden = !widget;
  document.getElementById('view-title').textContent = widget ? 'iPhone Widget' : 'Diary';
  document.title = widget ? 'Blake · iPhone Widget' : 'Blake · Nutrition';
  for (const [id, on] of [
    ['tab-diary', !widget],
    ['tab-diary-desktop', !widget],
    ['tab-widget', widget],
    ['tab-widget-desktop', widget],
  ]) {
    document.getElementById(id).setAttribute('aria-selected', on ? 'true' : 'false');
  }
}

function render() {
  applyView();
  renderDate();
  renderDiary();
  renderWidget();
}

function readRoute() {
  const params = new URLSearchParams(location.search);
  const date = params.get('date');
  return {
    date: date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null,
    view: location.hash === '#widget' ? 'widget' : 'diary',
  };
}

function writeRoute() {
  const url = new URL(location.href);
  if (state.date && state.today && state.date !== state.today) url.searchParams.set('date', state.date);
  else url.searchParams.delete('date');
  url.hash = state.view === 'widget' ? 'widget' : '';
  history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
}

function setView(view) {
  state.view = view === 'widget' ? 'widget' : 'diary';
  writeRoute();
  applyView();
  window.scrollTo(0, 0);
}

async function reload() {
  const token = ++loadToken;
  const date = state.date;
  try {
    const [day, widgetResult] = await Promise.all([
      api(`/api/day/${date}`),
      api('/api/widget').then((data) => ({ data })).catch((error) => ({ error })),
    ]);
    if (token !== loadToken) return;
    state.day = day;
    state.error = '';
    await loadStrava();
    if (widgetResult.error) state.widgetError = widgetResult.error.message;
    else {
      state.widget = widgetResult.data;
      state.widgetError = '';
    }
  } catch (error) {
    if (token !== loadToken) return;
    state.error = error.message;
  }
  render();
}

async function setDate(iso) {
  if (!iso || iso === state.date) return;
  state.date = iso;
  writeRoute();
  await reload();
}

function shiftDate(delta) {
  if (!state.date) return;
  setDate(addDays(state.date, delta));
}

function showForm(form) {
  for (const node of sheet.querySelectorAll('form')) node.hidden = node !== form;
  const heading = form.querySelector('h2');
  if (heading && heading.id) sheet.setAttribute('aria-labelledby', heading.id);
  const error = form.querySelector('.form-error');
  if (error) error.textContent = '';
  if (!sheet.open) sheet.showModal();
}

function setSaving(form, saving) {
  const button = form.querySelector('[type="submit"]');
  if (!button) return;
  button.disabled = saving;
  button.textContent = saving ? 'Saving…' : button.dataset.label;
  form.dataset.saving = saving ? '1' : '';
}

function setPressed(container, attr, value) {
  for (const button of container.querySelectorAll(`[${attr}]`)) {
    button.setAttribute('aria-pressed', button.getAttribute(attr) === value ? 'true' : 'false');
  }
}

function pressed(container, attr, fallback) {
  const button = container.querySelector('[aria-pressed="true"]');
  return button ? button.getAttribute(attr) : fallback;
}

function field(form, name) {
  return form.elements.namedItem(name);
}

function openMeal(meal) {
  const form = document.getElementById('form-meal');
  document.getElementById('meal-title').textContent = meal ? 'Edit meal' : 'Add meal';
  form.dataset.id = meal ? String(meal.id) : '';
  field(form, 'name').value = meal ? meal.name : '';
  field(form, 'date').value = meal ? meal.date : state.date;
  field(form, 'calories').value = meal ? meal.calories : '';
  field(form, 'protein').value = meal ? meal.protein : '';
  field(form, 'carbs').value = meal ? meal.carbs : '';
  field(form, 'fat').value = meal ? meal.fat : '';
  field(form, 'fiber').value = meal ? meal.fiber : '';
  setPressed(document.getElementById('meal-types'), 'data-meal', meal ? meal.mealType : defaultMealType());
  showForm(form);
  field(form, 'name').focus();
}

function openWeight() {
  const form = document.getElementById('form-weight');
  field(form, 'date').value = state.date || '';
  const current = state.day && state.day.goal ? state.day.goal.current : null;
  field(form, 'lbs').value = current == null ? '' : current;
  showForm(form);
  field(form, 'lbs').focus();
}

function openWorkout(workout) {
  const form = document.getElementById('form-workout');
  document.getElementById('workout-title').textContent = workout ? 'Edit workout' : 'Log workout';
  form.dataset.id = workout ? String(workout.id) : '';
  field(form, 'name').value = workout ? workout.name : '';
  field(form, 'date').value = workout ? workout.date : state.date;
  field(form, 'calories').value = workout && workout.calories != null ? workout.calories : '';
  field(form, 'durationMin').value = workout && workout.durationMin != null ? workout.durationMin : '';
  field(form, 'outputKj').value = workout && workout.outputKj != null ? workout.outputKj : '';
  field(form, 'notes').value = workout && workout.notes ? workout.notes : '';
  setPressed(document.getElementById('workout-sources'), 'data-source', workout ? workout.source : 'peloton');
  showForm(form);
  field(form, 'name').focus();
}

function openConfirm(title, body, handler) {
  document.getElementById('confirm-title').textContent = title;
  document.getElementById('confirm-body').textContent = body;
  confirmHandler = handler;
  showForm(document.getElementById('form-confirm'));
}

function numberOrZero(input) {
  return input.value === '' ? 0 : Number(input.value);
}

function numberOrNull(input) {
  return input.value === '' ? null : Number(input.value);
}

function bind() {
  if (bound) return;
  bound = true;
  document.getElementById('prev-day').addEventListener('click', () => shiftDate(-1));
  document.getElementById('next-day').addEventListener('click', () => shiftDate(1));
  document.getElementById('jump-today').addEventListener('click', () => {
    if (state.today) setDate(state.today);
  });
  document.getElementById('date-input').addEventListener('change', (event) => {
    if (/^\d{4}-\d{2}-\d{2}$/.test(event.target.value)) setDate(event.target.value);
  });
  for (const [id, view] of [
    ['tab-diary', 'diary'],
    ['tab-diary-desktop', 'diary'],
    ['tab-widget', 'widget'],
    ['tab-widget-desktop', 'widget'],
  ]) {
    document.getElementById(id).addEventListener('click', () => setView(view));
  }
  document.getElementById('diary-root').addEventListener('click', (event) => {
    const button = event.target.closest('[data-action]');
    if (!button || !state.day) return;
    const id = Number(button.dataset.id);
    const action = button.dataset.action;
    if (action === 'add-meal') openMeal(null);
    if (action === 'edit-meal') openMeal(state.day.meals.find((meal) => meal.id === id));
    if (action === 'delete-meal') {
      const meal = state.day.meals.find((item) => item.id === id);
      if (!meal) return;
      openConfirm('Delete this meal?', meal.name, async () => {
        await api(`/api/meals/${meal.id}`, { method: 'DELETE' });
        toast('Meal deleted');
        announce('Meal deleted');
        await reload();
      });
    }
    if (action === 'add-weight') openWeight();
    if (action === 'add-workout') openWorkout(null);
    if (action === 'strava-sync') syncStravaNow();
    if (action === 'strava-disconnect') {
      openConfirm('Disconnect Strava?', 'Synced workouts stay in the diary. You can reconnect anytime.', async () => {
        await api('/api/strava/disconnect', { method: 'POST' });
        await loadStrava();
        toast('Strava disconnected');
        renderDiary();
      });
    }
    if (action === 'edit-workout') openWorkout(state.day.workouts.find((workout) => workout.id === id));
    if (action === 'delete-workout') {
      const workout = state.day.workouts.find((item) => item.id === id);
      if (!workout) return;
      openConfirm('Delete this workout?', workout.name, async () => {
        await api(`/api/workouts/${workout.id}`, { method: 'DELETE' });
        toast('Workout deleted');
        await reload();
      });
    }
  });
  document.getElementById('meal-types').addEventListener('click', (event) => {
    const button = event.target.closest('[data-meal]');
    if (button) setPressed(document.getElementById('meal-types'), 'data-meal', button.dataset.meal);
  });
  document.getElementById('workout-sources').addEventListener('click', (event) => {
    const button = event.target.closest('[data-source]');
    if (button) setPressed(document.getElementById('workout-sources'), 'data-source', button.dataset.source);
  });
  document.getElementById('form-meal').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    if (form.dataset.saving === '1') return;
    const payload = {
      date: field(form, 'date').value,
      mealType: pressed(document.getElementById('meal-types'), 'data-meal', 'Snack'),
      name: field(form, 'name').value,
      calories: numberOrZero(field(form, 'calories')),
      protein: numberOrZero(field(form, 'protein')),
      carbs: numberOrZero(field(form, 'carbs')),
      fat: numberOrZero(field(form, 'fat')),
      fiber: numberOrZero(field(form, 'fiber')),
    };
    const id = form.dataset.id;
    try {
      setSaving(form, true);
      if (id) await api(`/api/meals/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
      else await api('/api/meals', { method: 'POST', body: JSON.stringify(payload) });
      sheet.close();
      toast(id ? 'Meal updated' : 'Meal added');
      announce(id ? 'Meal updated' : 'Meal added');
      if (payload.date && payload.date !== state.date) state.date = payload.date;
      await reload();
    } catch (error) {
      document.getElementById('meal-error').textContent = error.message;
    } finally {
      setSaving(form, false);
    }
  });
  document.getElementById('form-weight').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    if (form.dataset.saving === '1') return;
    const payload = { date: field(form, 'date').value, lbs: Number(field(form, 'lbs').value) };
    try {
      setSaving(form, true);
      await api('/api/weight', { method: 'POST', body: JSON.stringify(payload) });
      sheet.close();
      toast('Weigh-in saved');
      announce('Weigh-in saved');
      if (payload.date && payload.date !== state.date) state.date = payload.date;
      await reload();
    } catch (error) {
      document.getElementById('weight-error').textContent = error.message;
    } finally {
      setSaving(form, false);
    }
  });
  document.getElementById('form-workout').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    if (form.dataset.saving === '1') return;
    const payload = {
      date: field(form, 'date').value,
      name: field(form, 'name').value,
      source: pressed(document.getElementById('workout-sources'), 'data-source', 'peloton'),
      calories: numberOrNull(field(form, 'calories')),
      durationMin: numberOrNull(field(form, 'durationMin')),
      outputKj: numberOrNull(field(form, 'outputKj')),
      notes: field(form, 'notes').value,
    };
    const id = form.dataset.id;
    try {
      setSaving(form, true);
      if (id) await api(`/api/workouts/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
      else await api('/api/workouts', { method: 'POST', body: JSON.stringify(payload) });
      sheet.close();
      toast(id ? 'Workout updated' : 'Workout added');
      if (payload.date && payload.date !== state.date) state.date = payload.date;
      await reload();
    } catch (error) {
      document.getElementById('workout-error').textContent = error.message;
    } finally {
      setSaving(form, false);
    }
  });
  document.getElementById('form-confirm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    if (form.dataset.saving === '1' || !confirmHandler) return;
    try {
      setSaving(form, true);
      const run = confirmHandler;
      await run();
      confirmHandler = null;
      if (sheet.open) sheet.close();
    } catch (error) {
      document.getElementById('confirm-error').textContent = error.message;
    } finally {
      setSaving(form, false);
    }
  });
  sheet.addEventListener('click', (event) => {
    if (event.target === sheet || event.target.closest('[data-close]')) sheet.close();
  });
  document.getElementById('copy-script').addEventListener('click', () => copyText(state.script, 'Script copied'));
  document.getElementById('copy-url').addEventListener('click', () => copyText(`${location.origin}/`, 'URL copied'));
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    const tag = document.activeElement && document.activeElement.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (sheet.open || state.view !== 'diary') return;
    event.preventDefault();
    shiftDate(event.key === 'ArrowLeft' ? -1 : 1);
  });
  window.addEventListener('hashchange', () => {
    const view = location.hash === '#widget' ? 'widget' : 'diary';
    if (view !== state.view) {
      state.view = view;
      applyView();
    }
  });
}

async function init() {
  bind();
  readStravaBanner();
  const route = readRoute();
  state.view = route.view;
  try {
    const todayPayload = await api('/api/day/today');
    state.today = todayPayload.date;
    state.date = route.date || todayPayload.date;
    const dayPromise = state.date === todayPayload.date
      ? Promise.resolve(todayPayload)
      : api(`/api/day/${state.date}`);
    const [day, widgetResult, scriptResult] = await Promise.all([
      dayPromise,
      api('/api/widget').then((data) => ({ data })).catch((error) => ({ error })),
      fetch('/api/scriptable.js').then(async (response) => {
        if (!response.ok) throw new Error('Could not load the Scriptable script');
        return { text: await response.text() };
      }).catch((error) => ({ error })),
    ]);
    state.day = day;
    state.error = '';
    await loadStrava();
    if (widgetResult.error) state.widgetError = widgetResult.error.message;
    else {
      state.widget = widgetResult.data;
      state.widgetError = '';
    }
    if (scriptResult.error) state.scriptError = scriptResult.error.message;
    else {
      state.script = scriptResult.text;
      state.scriptError = '';
    }
  } catch (error) {
    state.error = error.message || 'Could not load the diary';
  }
  writeRoute();
  render();
}

init().catch((error) => {
  const root = document.getElementById('diary-root');
  root.replaceChildren(el('div', { class: 'banner', role: 'alert' }, error.message || 'Could not start the diary'));
});
