import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const base = process.env.BASE_URL || 'http://127.0.0.1:3000';
const out = process.env.SHOT_DIR || '/tmp/blake-shots';
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const errors = [];

async function watch(page) {
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console: ${msg.text()}`);
  });
  page.on('requestfailed', (request) => {
    errors.push(`requestfailed: ${request.url()} ${request.failure()?.errorText || ''}`);
  });
}

async function shot(page, name) {
  await page.screenshot({ path: path.join(out, name), fullPage: true });
}

const mobile = await browser.newContext({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
  hasTouch: true,
  isMobile: true,
  userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
});
await mobile.grantPermissions(['clipboard-read', 'clipboard-write']);
const phone = await mobile.newPage();
await watch(phone);
await phone.goto(base, { waitUntil: 'networkidle' });
await phone.getByTestId('remaining').waitFor();
const remaining = (await phone.getByTestId('remaining').innerText()).trim();
if (remaining !== '900') errors.push(`expected 900 remaining, saw ${remaining}`);
await phone.getByTestId('macro-fat').getByText('near limit').waitFor();
await phone.getByText("Snarf's 7\" Turkey & Swiss (no mustard, with mayo & veggies)").waitFor();
await phone.getByText('Morning Peloton ride').waitFor();
await phone.getByTestId('weight-current').waitFor();
if ((await phone.getByTestId('weight-current').innerText()).trim() !== '178.0') errors.push('weight');
if ((await phone.getByTestId('weight-days').innerText()).trim() !== '70') errors.push('days');
await phone.getByTestId('chart').getByText('Dec 21').waitFor();
await phone.getByTestId('chart').getByText('Mar 1').waitFor();
const overflow = await phone.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
if (overflow) errors.push('mobile horizontal overflow');
await shot(phone, 'mobile-diary.png');

const chart = phone.getByTestId('chart');
await chart.evaluate((node) => node.scrollIntoView({ block: 'center', inline: 'nearest' }));
const box = await chart.boundingBox();
await phone.mouse.move(box.x + box.width * 0.42, box.y + box.height * 0.42);
await phone.getByTestId('chart').locator('.tip').waitFor();
await shot(phone, 'mobile-chart-hover.png');

await phone.getByRole('button', { name: 'Add meal' }).first().click();
await phone.getByRole('heading', { name: 'Add meal' }).waitFor();
await phone.locator('#form-meal input[name="name"]').fill('Test yogurt');
await phone.locator('#form-meal input[name="calories"]').fill('180');
await phone.locator('#form-meal input[name="protein"]').fill('15');
await phone.locator('#form-meal input[name="carbs"]').fill('12');
await phone.locator('#form-meal input[name="fat"]').fill('6');
await phone.locator('#form-meal input[name="fiber"]').fill('0');
await phone.locator('#form-meal button[type="submit"]').click();
await phone.getByText('Test yogurt').waitFor();
if ((await phone.getByTestId('remaining').innerText()).trim() !== '720') errors.push('remaining after add');
await shot(phone, 'mobile-added-meal.png');

await phone.getByTestId('meal').filter({ hasText: 'Test yogurt' }).getByRole('button', { name: 'Edit' }).click();
await phone.locator('#form-meal input[name="calories"]').fill('200');
await phone.locator('#form-meal button[type="submit"]').click();
await phone.locator('#sheet').waitFor({ state: 'hidden' });
await phone.getByTestId('meal').filter({ hasText: 'Test yogurt' }).locator('.meal-kcal', { hasText: '200' }).waitFor();

await phone.getByTestId('meal').filter({ hasText: 'Test yogurt' }).getByRole('button', { name: 'Delete' }).click();
await phone.locator('#form-confirm button[type="submit"]').click();
await phone.getByTestId('meal').filter({ hasText: 'Test yogurt' }).waitFor({ state: 'detached' });
if ((await phone.getByTestId('remaining').innerText()).trim() !== '900') errors.push('remaining after delete');

await phone.getByRole('button', { name: 'Previous day' }).click();
await phone.getByText('Nothing logged').waitFor();
await phone.getByRole('button', { name: 'Next day' }).click();
await phone.getByText('Chick-fil-A Hash Browns').waitFor();

await phone.getByRole('button', { name: 'Log weigh-in' }).click();
await phone.locator('#form-weight input[name="lbs"]').fill('177.6');
await phone.locator('#form-weight button[type="submit"]').click();
await phone.getByTestId('weight-current').getByText('177.6').waitFor();
await phone.getByTestId('pace-label').getByText(/ahead of pace/).waitFor();
await shot(phone, 'mobile-weigh-in.png');
await phone.getByRole('button', { name: 'Log weigh-in' }).click();
await phone.locator('#form-weight input[name="lbs"]').fill('178');
await phone.locator('#form-weight button[type="submit"]').click();
await phone.getByTestId('weight-current').getByText('178.0').waitFor();

await phone.getByTestId('workout').getByRole('button', { name: 'Edit' }).click();
await phone.locator('#workout-sources button[data-source="strava"]').click();
await phone.locator('#form-workout input[name="calories"]').fill('320');
await phone.locator('#form-workout input[name="durationMin"]').fill('30');
await phone.locator('#form-workout input[name="outputKj"]').fill('240');
await phone.locator('#form-workout button[type="submit"]').click();
await phone.locator('#sheet').waitFor({ state: 'hidden' });
await phone.getByTestId('workout').getByText('320 kcal').waitFor();
await phone.getByTestId('workout').getByText('Strava', { exact: true }).waitFor();
await phone.getByTestId('workout').getByRole('button', { name: 'Edit' }).click();
await phone.locator('#workout-sources button[data-source="peloton"]').click();
await phone.locator('#form-workout input[name="calories"]').fill('');
await phone.locator('#form-workout input[name="durationMin"]').fill('');
await phone.locator('#form-workout input[name="outputKj"]').fill('');
await phone.locator('#form-workout textarea[name="notes"]').fill('Placeholder - edit with Strava calories, duration, and output.');
await phone.locator('#form-workout button[type="submit"]').click();
await phone.getByText('Add Strava or Peloton calories, duration, and output').waitFor();

await phone.getByRole('button', { name: 'Widget' }).click();
await phone.getByRole('heading', { name: 'iPhone Widget' }).waitFor();
const stepDisplay = await phone.evaluate(() => getComputedStyle(document.querySelector('.steps strong')).display);
if (stepDisplay !== 'inline') errors.push(`step label display ${stepDisplay}`);
const stepText = await phone.locator('.steps li').nth(2).innerText();
if (!stepText.includes('Medium or Large')) errors.push(`step 3 text ${stepText}`);
await phone.locator('#preview-medium').getByText('900').waitFor();
await phone.locator('#preview-large').getByText('124g protein left').waitFor();
await phone.locator('#preview-large').getByText('24g fiber left').waitFor();
const script = await phone.locator('#script-code').evaluate((node) => node.textContent);
const origin = new URL(phone.url()).origin;
if (!script.includes(`${origin}/api/widget`)) errors.push('script missing widget url');
if (!script.includes('DrawContext')) errors.push('script missing DrawContext');
if (!script.includes('FileManager')) errors.push('script missing FileManager');
await phone.getByTestId('copy-script').click();
await phone.getByText('Script copied').waitFor();
const copied = await phone.evaluate(() => navigator.clipboard.readText());
if (copied.trim() !== script.trim()) errors.push('clipboard script mismatch');
await shot(phone, 'mobile-widget.png');
const widgetOverflow = await phone.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
if (widgetOverflow) errors.push('widget tab horizontal overflow');

const desktop = await browser.newContext({ viewport: { width: 1280, height: 800 } });
const desk = await desktop.newPage();
await watch(desk);
await desk.goto(base, { waitUntil: 'networkidle' });
await desk.getByTestId('remaining').waitFor();
await desk.getByRole('tab', { name: 'Diary' }).waitFor();
const deskOverflow = await desk.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
if (deskOverflow) errors.push('desktop horizontal overflow');
await shot(desk, 'desktop-diary.png');
await desk.getByRole('tab', { name: 'iPhone Widget' }).click();
await desk.locator('#preview-large').getByText('178.0').waitFor();
await shot(desk, 'desktop-widget.png');

await browser.close();
if (errors.length) {
  console.error(errors.join('\n'));
  process.exit(1);
}
console.log(`ok ${out}`);
