// Blake Nutrition — Scriptable Home Screen widget
// Medium: calorie ring and protein, carbs, fat, and fiber bars.
// Large: adds the 178 -> 165 pace line, weigh-in dots, and protein/fiber left.
// Small: calorie ring and protein left.
//
// 1. Install Scriptable from the App Store.
// 2. Paste this script and name it Blake Nutrition.
// 3. Add a Medium or Large Scriptable widget and choose this script.
// 4. Edit Widget, set When Interacting to Open URL, and paste the dashboard link.
//
// Data: __API_URL__
// Dashboard: __DASHBOARD_URL__

const API_URL = "__API_URL__";
const DASHBOARD_URL = "__DASHBOARD_URL__";
const PREVIEW_FAMILY = "large";
const CACHE_NAME = "blake-nutrition-widget-v1.json";

const COLORS = {
  bg: "#07080A",
  track: "#2A3038",
  card: "#161B22",
  text: "#F4F7FB",
  muted: "#8E98A6",
  good: "#3DDC97",
  warn: "#FFC857",
  over: "#FF4D55",
  protein: "#3EC6E0",
  carbs: "#E6B325",
  carbsGood: "#8FCE6B",
  fat: "#FF8B6B",
  fiber: "#3DDC97",
  line: "#7D8794",
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function normalizeFamily(family) {
  const name = String(family || "");
  if (name.indexOf("accessory") === 0) return "small";
  if (name === "small" || name === "medium" || name === "large") return name;
  return "medium";
}

function isPayload(data) {
  return !!(
    data &&
    data.date &&
    data.calories &&
    data.macros &&
    data.weight &&
    data.macros.protein &&
    data.macros.carbs &&
    data.macros.fat &&
    data.macros.fiber
  );
}

async function loadPayload() {
  const fm = FileManager.local();
  const cachePath = fm.joinPath(fm.documentsDirectory(), CACHE_NAME);
  try {
    const request = new Request(API_URL);
    request.timeoutInterval = 12;
    const json = await request.loadJSON();
    if (!isPayload(json)) throw new Error("Unexpected response");
    try {
      fm.writeString(cachePath, JSON.stringify(json));
    } catch (error) {
      // A failed cache write should not blank the widget.
    }
    return { data: json, offline: false };
  } catch (error) {
    try {
      if (fm.fileExists(cachePath)) {
        const cached = JSON.parse(fm.readString(cachePath));
        if (isPayload(cached)) return { data: cached, offline: true };
      }
    } catch (readError) {
      // Ignore a broken cache and draw the offline state.
    }
    return { data: null, offline: true };
  }
}

function parseISO(iso) {
  const parts = String(iso || "").split("-");
  return Date.UTC(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
}

function daysBetween(startISO, endISO) {
  return Math.round((parseISO(endISO) - parseISO(startISO)) / 86400000);
}

function formatDate(iso) {
  const parts = String(iso).split("-");
  const month = MONTHS[Number(parts[1]) - 1] || "";
  return (month + " " + Number(parts[2])).toUpperCase();
}

function formatMacro(value) {
  const rounded = Math.round(Number(value) * 10) / 10;
  if (!isFinite(rounded)) return "0";
  if (Math.abs(rounded - Math.round(rounded)) < 0.05) return String(Math.round(rounded));
  return rounded.toFixed(1);
}

function formatKcal(value) {
  const rounded = Math.round(Number(value));
  const sign = rounded < 0 ? "-" : "";
  const digits = String(Math.abs(rounded));
  return sign + digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function formatLbs(value) {
  const n = Number(value);
  if (!isFinite(n)) return "--";
  return n.toFixed(1);
}

function calorieColor(calories) {
  const consumed = Number(calories.consumed) || 0;
  const target = Number(calories.target) || 0;
  const min = calories.min == null ? target : Number(calories.min);
  const max = calories.max == null ? target : Number(calories.max);
  if (consumed > max) return new Color(COLORS.over);
  if (consumed > target) return new Color(COLORS.fat);
  if (consumed >= min || (target > 0 && consumed >= target * 0.9)) return new Color(COLORS.warn);
  return new Color(COLORS.good);
}

function macroColor(key, macro) {
  const consumed = Number(macro.consumed) || 0;
  const target = Number(macro.target) || 0;
  const min = macro.min == null ? target : Number(macro.min);
  const max = macro.max == null ? target : Number(macro.max);
  if (key === "protein") return new Color(COLORS.protein);
  if (key === "fiber") return new Color(COLORS.fiber);
  if (key === "carbs") {
    if (consumed >= min && consumed <= max) return new Color(COLORS.carbsGood);
    return new Color(COLORS.carbs);
  }
  if (consumed >= target * 0.85 || consumed > max) return new Color(COLORS.over);
  return new Color(COLORS.fat);
}

function remainingPhrase(macro, noun) {
  const diff = Math.round((Number(macro.target) - Number(macro.consumed)) * 10) / 10;
  const amount = formatMacro(Math.abs(diff));
  if (diff >= 0) return amount + "g " + noun + " left";
  return amount + "g " + noun + " over";
}

function sortedHistory(weight) {
  const list = [];
  const rows = weight.history || [];
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (!row || !row.date || !isFinite(Number(row.lbs))) continue;
    list.push({ date: row.date, lbs: Number(row.lbs) });
  }
  list.sort(function (a, b) {
    if (a.date < b.date) return -1;
    if (a.date > b.date) return 1;
    return 0;
  });
  return list;
}

function pacePhrase(data) {
  const weight = data.weight;
  if (weight.current == null || !weight.startDate || !weight.targetDate) return "Log a weigh-in";
  const total = Math.max(1, daysBetween(weight.startDate, weight.targetDate));
  const elapsed = Math.min(Math.max(daysBetween(weight.startDate, data.date), 0), total);
  const expected = Number(weight.start) + ((Number(weight.goal) - Number(weight.start)) * elapsed) / total;
  const delta = expected - Number(weight.current);
  let pace = "On pace";
  if (delta > 0.15) pace = formatMacro(delta) + " lb ahead";
  else if (delta < -0.15) pace = formatMacro(Math.abs(delta)) + " lb behind";
  return pace + " · " + formatLbs(weight.goal) + " goal";
}

function makeContext(width, height) {
  const ctx = new DrawContext();
  ctx.size = new Size(width, height);
  ctx.opaque = true;
  ctx.respectScreenScale = true;
  ctx.setFillColor(new Color(COLORS.bg));
  ctx.fillRect(new Rect(0, 0, width, height));
  return ctx;
}

function paint(ctx, text, rect, font, color, align) {
  ctx.setFont(font);
  ctx.setTextColor(color);
  if (align === "center") ctx.setTextAlignedCenter();
  else if (align === "right") ctx.setTextAlignedRight();
  else ctx.setTextAlignedLeft();
  ctx.drawTextInRect(String(text), rect);
}

function roundFill(ctx, x, y, w, h, radius, color) {
  const path = new Path();
  path.addRoundedRect(new Rect(x, y, w, h), radius, radius);
  ctx.addPath(path);
  ctx.setFillColor(color);
  ctx.fillPath();
}

function strokeLine(ctx, x1, y1, x2, y2, width, color) {
  const path = new Path();
  path.move(new Point(x1, y1));
  path.addLine(new Point(x2, y2));
  ctx.addPath(path);
  ctx.setStrokeColor(color);
  ctx.setLineWidth(width);
  ctx.strokePath();
}

function drawRing(ctx, cx, cy, radius, width, pct, color) {
  const rect = new Rect(cx - radius, cy - radius, radius * 2, radius * 2);
  ctx.setStrokeColor(new Color(COLORS.track));
  ctx.setLineWidth(width);
  ctx.strokeEllipse(rect);
  const clamped = Math.max(0, Math.min(pct, 1));
  if (clamped <= 0.001) return;
  ctx.setStrokeColor(color);
  ctx.setLineWidth(width);
  if (clamped >= 0.999) {
    ctx.strokeEllipse(rect);
    return;
  }
  const start = -Math.PI / 2;
  const end = start + Math.PI * 2 * clamped;
  const steps = Math.max(28, Math.ceil(clamped * 96));
  const path = new Path();
  for (let i = 0; i <= steps; i += 1) {
    const angle = start + ((end - start) * i) / steps;
    const point = new Point(cx + radius * Math.cos(angle), cy + radius * Math.sin(angle));
    if (i === 0) path.move(point);
    else path.addLine(point);
  }
  ctx.addPath(path);
  ctx.strokePath();
  const cap = width / 2;
  ctx.setFillColor(color);
  const caps = [start, end];
  for (let i = 0; i < caps.length; i += 1) {
    const px = cx + radius * Math.cos(caps[i]);
    const py = cy + radius * Math.sin(caps[i]);
    ctx.fillEllipse(new Rect(px - cap, py - cap, width, width));
  }
}

function drawCenter(ctx, cx, cy, radius, value, caption, captionColor) {
  const size = value.length >= 6 ? 16 : value.length >= 5 ? 18 : 22;
  paint(
    ctx,
    value,
    new Rect(cx - radius + 8, cy - 16, (radius - 8) * 2, 24),
    Font.boldSystemFont(size),
    new Color(COLORS.text),
    "center",
  );
  paint(
    ctx,
    caption,
    new Rect(cx - radius + 6, cy + 8, (radius - 6) * 2, 14),
    Font.boldSystemFont(10),
    captionColor,
    "center",
  );
}

function drawBar(ctx, x, y, w, h, pct, color) {
  roundFill(ctx, x, y, w, h, h / 2, new Color(COLORS.track));
  const clamped = Math.max(0, Math.min(pct, 1));
  const fillW = w * clamped;
  if (fillW >= 1.5) roundFill(ctx, x, y, Math.min(w, fillW), h, h / 2, color);
}

function drawMacroRow(ctx, x, y, w, name, macro, color) {
  const target = Number(macro.target) || 0;
  const consumed = Number(macro.consumed) || 0;
  paint(ctx, name, new Rect(x, y, w * 0.48, 15), Font.mediumSystemFont(12), new Color(COLORS.text), "left");
  paint(
    ctx,
    formatMacro(consumed) + " / " + formatMacro(target) + "g",
    new Rect(x, y, w, 15),
    Font.mediumSystemFont(11),
    new Color(COLORS.muted),
    "right",
  );
  drawBar(ctx, x, y + 16, w, 7, target > 0 ? consumed / target : 0, color);
}

function drawMacros(ctx, x, y, w, data) {
  const rows = [
    ["protein", "Protein"],
    ["carbs", "Carbs"],
    ["fat", "Fat"],
    ["fiber", "Fiber"],
  ];
  for (let i = 0; i < rows.length; i += 1) {
    const key = rows[i][0];
    const macro = data.macros[key];
    drawMacroRow(ctx, x, y + i * 28, w, rows[i][1], macro, macroColor(key, macro));
  }
}

function drawHeader(ctx, width, data, offline, compact) {
  const title = data.name ? String(data.name).toUpperCase() : "BLAKE";
  const workoutText = compact ? "" : workoutPhrase(data, width < 200);
  let dateText = compact && offline ? "OFFLINE" : formatDate(data.date) + (offline && !compact ? " · OFFLINE" : "");
  if (workoutText && !offline) dateText = workoutText + "  ·  " + dateText;
  paint(ctx, title, new Rect(16, 12, 90, 16), Font.boldSystemFont(12), offline && compact ? new Color(COLORS.warn) : new Color(COLORS.text), "left");
  paint(
    ctx,
    dateText,
    new Rect(100, 12, width - 116, 16),
    Font.mediumSystemFont(workoutText ? 10 : 11),
    offline ? new Color(COLORS.warn) : workoutText ? new Color("#FC7A3D") : new Color(COLORS.muted),
    "right",
  );
}

function drawWeightGraph(ctx, rect, weight) {
  roundFill(ctx, rect.x, rect.y, rect.w, rect.h, 10, new Color(COLORS.card));
  const history = sortedHistory(weight);
  const startDate = weight.startDate || (history[0] && history[0].date) || "2026-12-21";
  const endDate = weight.targetDate || startDate;
  const startLbs = Number(weight.start);
  const goalLbs = Number(weight.goal);
  const values = [startLbs, goalLbs];
  for (let i = 0; i < history.length; i += 1) values.push(history[i].lbs);
  let minV = Math.min.apply(null, values);
  let maxV = Math.max.apply(null, values);
  const padV = Math.max(0.8, (maxV - minV) * 0.22);
  minV -= padV;
  maxV += padV;
  if (!(maxV > minV)) {
    minV -= 1;
    maxV += 1;
  }
  const inset = 8;
  const plotX = rect.x + inset;
  const plotY = rect.y + inset;
  const plotW = rect.w - inset * 2;
  const plotH = rect.h - inset * 2;
  const span = Math.max(1, daysBetween(startDate, endDate));

  function xFor(iso) {
    const t = Math.max(0, Math.min(1, daysBetween(startDate, iso) / span));
    return plotX + t * plotW;
  }
  function yFor(lbs) {
    const t = (lbs - minV) / (maxV - minV);
    return plotY + plotH - t * plotH;
  }

  const x1 = xFor(startDate);
  const y1 = yFor(startLbs);
  const x2 = xFor(endDate);
  const y2 = yFor(goalLbs);
  const dashes = 16;
  for (let i = 0; i < dashes; i += 2) {
    const a = i / dashes;
    const b = Math.min(1, (i + 1) / dashes);
    strokeLine(
      ctx,
      x1 + (x2 - x1) * a,
      y1 + (y2 - y1) * a,
      x1 + (x2 - x1) * b,
      y1 + (y2 - y1) * b,
      1.5,
      new Color(COLORS.line),
    );
  }

  if (history.length >= 2) {
    for (let i = 1; i < history.length; i += 1) {
      strokeLine(
        ctx,
        xFor(history[i - 1].date),
        yFor(history[i - 1].lbs),
        xFor(history[i].date),
        yFor(history[i].lbs),
        2,
        new Color(COLORS.protein),
      );
    }
  }
  for (let i = 0; i < history.length; i += 1) {
    const px = xFor(history[i].date);
    const py = yFor(history[i].lbs);
    ctx.setFillColor(new Color(COLORS.card));
    ctx.fillEllipse(new Rect(px - 4.2, py - 4.2, 8.4, 8.4));
    ctx.setFillColor(new Color(COLORS.protein));
    ctx.fillEllipse(new Rect(px - 2.6, py - 2.6, 5.2, 5.2));
  }
}

function drawCallouts(ctx, y, data) {
  const protein = remainingPhrase(data.macros.protein, "protein");
  const fiber = remainingPhrase(data.macros.fiber, "fiber");
  const w = 149;
  roundFill(ctx, 16, y, w, 22, 8, new Color("#12343A"));
  roundFill(ctx, 173, y, w, 22, 8, new Color("#12382C"));
  paint(ctx, protein, new Rect(24, y + 4, w - 16, 15), Font.mediumSystemFont(11), new Color(COLORS.protein), "left");
  paint(ctx, fiber, new Rect(181, y + 4, w - 16, 15), Font.mediumSystemFont(11), new Color(COLORS.fiber), "left");
}

function drawEmpty(ctx, width, height) {
  paint(ctx, "Offline", new Rect(16, height / 2 - 28, width - 32, 24), Font.boldSystemFont(18), new Color(COLORS.text), "center");
  const detail = height > 200 ? "Connect once while online. The last diary stays on the widget." : "No cached diary";
  paint(ctx, detail, new Rect(20, height / 2 + 2, width - 40, 36), Font.regularSystemFont(12), new Color(COLORS.muted), "center");
}

// Today's workouts, shown only when at least one is logged or synced.
function workoutPhrase(data, compact) {
  const workouts = data.workouts;
  if (!workouts || !(Number(workouts.count) > 0)) return "";
  const count = Number(workouts.count);
  const parts = [count === 1 ? "1 WORKOUT" : count + " WORKOUTS"];
  if (!compact && Number(workouts.minutes) > 0) parts.push(formatMacro(workouts.minutes) + " MIN");
  if (Number(workouts.activeCalories) > 0) parts.push(formatKcal(workouts.activeCalories) + " KCAL");
  return parts.join(" · ");
}

function drawSmall(ctx, data, offline) {
  drawHeader(ctx, 158, data, offline, true);
  const calories = data.calories;
  const target = Number(calories.target) || 0;
  const consumed = Number(calories.consumed) || 0;
  const remaining = calories.remaining == null ? target - consumed : Number(calories.remaining);
  const over = remaining < 0;
  const color = calorieColor(calories);
  drawRing(ctx, 79, 74, 38, 8, target > 0 ? consumed / target : 0, color);
  drawCenter(ctx, 79, 74, 38, formatKcal(Math.abs(remaining)), over ? "OVER" : "LEFT", color);
  paint(
    ctx,
    remainingPhrase(data.macros.protein, "protein"),
    new Rect(8, 126, 142, 16),
    Font.mediumSystemFont(11),
    new Color(COLORS.protein),
    "center",
  );
}

function drawMedium(ctx, data, offline) {
  drawHeader(ctx, 338, data, offline, false);
  const calories = data.calories;
  const target = Number(calories.target) || 0;
  const consumed = Number(calories.consumed) || 0;
  const remaining = calories.remaining == null ? target - consumed : Number(calories.remaining);
  const over = remaining < 0;
  const color = calorieColor(calories);
  drawRing(ctx, 74, 96, 42, 8, target > 0 ? consumed / target : 0, color);
  drawCenter(ctx, 74, 96, 42, formatKcal(Math.abs(remaining)), over ? "OVER" : "LEFT", color);
  drawMacros(ctx, 132, 40, 190, data);
}

function drawLarge(ctx, data, offline) {
  drawHeader(ctx, 338, data, offline, false);
  const calories = data.calories;
  const target = Number(calories.target) || 0;
  const consumed = Number(calories.consumed) || 0;
  const remaining = calories.remaining == null ? target - consumed : Number(calories.remaining);
  const over = remaining < 0;
  const color = calorieColor(calories);
  drawRing(ctx, 76, 100, 44, 9, target > 0 ? consumed / target : 0, color);
  drawCenter(ctx, 76, 100, 44, formatKcal(Math.abs(remaining)), over ? "OVER" : "LEFT", color);
  drawMacros(ctx, 138, 44, 184, data);

  const weight = data.weight;
  const shown = weight.current == null ? weight.start : weight.current;
  const days = Number(weight.daysLeft) || 0;
  paint(ctx, "WEIGHT", new Rect(16, 162, 150, 14), Font.boldSystemFont(11), new Color(COLORS.muted), "left");
  paint(ctx, formatLbs(shown), new Rect(16, 176, 150, 30), Font.boldSystemFont(26), new Color(COLORS.text), "left");
  paint(ctx, days === 0 ? "Goal" : String(days), new Rect(180, 176, 142, 30), Font.boldSystemFont(26), new Color(COLORS.text), "right");
  paint(ctx, pacePhrase(data), new Rect(16, 208, 178, 16), Font.mediumSystemFont(11), new Color(COLORS.muted), "left");
  paint(ctx, days === 0 ? "goal day" : "days left", new Rect(198, 208, 124, 16), Font.mediumSystemFont(11), new Color(COLORS.muted), "right");
  drawWeightGraph(ctx, { x: 16, y: 230, w: 306, h: 80 }, weight);
  drawCallouts(ctx, 318, data);
}

function buildWidget(family, payload) {
  const sizes = {
    small: [158, 158],
    medium: [338, 158],
    large: [338, 354],
  };
  const size = sizes[family] || sizes.medium;
  const ctx = makeContext(size[0], size[1]);
  if (!payload.data) drawEmpty(ctx, size[0], size[1]);
  else if (family === "small") drawSmall(ctx, payload.data, payload.offline);
  else if (family === "large") drawLarge(ctx, payload.data, payload.offline);
  else drawMedium(ctx, payload.data, payload.offline);

  const widget = new ListWidget();
  widget.setPadding(0, 0, 0, 0);
  widget.backgroundColor = new Color(COLORS.bg);
  widget.backgroundImage = ctx.getImage();
  widget.url = DASHBOARD_URL;
  widget.refreshAfterDate = new Date(Date.now() + 15 * 60 * 1000);
  return widget;
}

const payload = await loadPayload();
const family = normalizeFamily(config.widgetFamily || PREVIEW_FAMILY);
const widget = buildWidget(family, payload);
if (config.runsInWidget) {
  Script.setWidget(widget);
} else if (family === "small") {
  Script.setWidget(widget);
  await widget.presentSmall();
} else if (family === "medium") {
  Script.setWidget(widget);
  await widget.presentMedium();
} else {
  Script.setWidget(widget);
  await widget.presentLarge();
}
Script.complete();
