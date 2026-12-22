import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const source = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '..', 'widget', 'scriptable.js'),
  'utf8',
);

export function renderScript(origin) {
  const apiUrl = `${origin}/api/widget`;
  const dashboardUrl = `${origin}/`;
  if (/["\\\r\n<>]/.test(apiUrl) || /["\\\r\n<>]/.test(dashboardUrl)) {
    throw new Error('Unsafe origin');
  }
  return source.replaceAll('__API_URL__', apiUrl).replaceAll('__DASHBOARD_URL__', dashboardUrl);
}
