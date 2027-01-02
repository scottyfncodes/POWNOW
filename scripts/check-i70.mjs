#!/usr/bin/env node
/*
 * Checks POW NOW's I-70 times against what CDOT measures, for a few hours, and prints how far off they were.
 *
 *   npm run check:i70 -- --hours 5          the live site, every 15 minutes
 *   npm run check:i70 -- --busy-days        stops at once on a day with no ski rush
 *   npm run check:i70 -- --url http://localhost:8787
 *
 * CDOT's times stay in this process's memory and end with it; only POW NOW's error is printed. Never asks Google.
 * See docs/checking-i70.md.
 */
import { appendFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { createServer } from 'vite';

const { values } = parseArgs({
  options: {
    hours: { type: 'string', default: '5' },
    every: { type: 'string', default: '15' },
    url: { type: 'string', default: 'https://pownow.vercel.app' },
    'busy-days': { type: 'boolean', default: false },
  },
});
const hours = Number(values.hours);
const every = Number(values.every);
// CDOT republishes every few minutes and riders share the same proxy: more often than this learns nothing.
if (!(hours > 0) || !(every >= 5)) {
  console.error('--hours must be above 0 and --every at least 5 minutes.');
  process.exit(1);
}

// Vite only to load the app's own TypeScript, so what is checked is the code riders run.
const vite = await createServer({ server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true } });
const { look, quietDay, report } = await vite.ssrLoadModule('/src/validation/corridorCheck.ts');

const samples = [];
const conditions = [];
const looks = { tried: 0, failed: 0, noRoadReport: 0 };
let done = false;

async function finish(code = 0) {
  if (done) return;
  done = true;
  const text = report(samples, looks, conditions);
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
  await vite.close();
  process.exit(code);
}
// Stopped early still reports what it saw.
process.on('SIGINT', () => void finish());
process.on('SIGTERM', () => void finish());

if (values['busy-days'] && quietDay(Date.now())) {
  console.log('No ski rush expected today. Nothing to check.');
  await vite.close();
  process.exit(0);
}

const until = Date.now() + hours * 3_600_000;
for (;;) {
  const started = Date.now();
  looks.tried += 1;
  const seen = await look(values.url, started).catch((error) => ({ failed: error instanceof Error ? error.message : 'failed' }));
  if ('failed' in seen) {
    looks.failed += 1;
    console.error(`look ${looks.tried}: ${seen.failed}`);
  } else {
    // A stretch CDOT has not republished since the last look is the same measurement.
    const fresh = seen.samples.filter((sample) => !samples.some((old) => old.stretch === sample.stretch && old.leg === sample.leg && old.atMs === sample.atMs));
    samples.push(...fresh);
    conditions.push(seen.conditions);
    if (!seen.roadReport) looks.noRoadReport += 1;
    console.error(`look ${looks.tried}: ${fresh.length} new measurements`);
  }
  const next = started + every * 60_000;
  if (next > until) break;
  await new Promise((resolve) => setTimeout(resolve, next - Date.now()));
}
// Every look failing is a broken check, not a quiet road.
await finish(looks.failed === looks.tried ? 1 : 0);
