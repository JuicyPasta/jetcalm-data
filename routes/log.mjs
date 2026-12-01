// The route log job (ROUTES.md).
//
// usage: node routes/log.mjs [--base URL | --dir path/to/v1] [--out routes/log] [--now 2026-12-01T00:40:00Z] [--dry]
//
// Reads the published manifest and, for each departure time the current
// build is due for, writes one file with a row per route. Running it again
// writes nothing new. Exits 1 if a departure time could not be logged.
//
// --dry computes those departure times again, whether logged or not, prints
// the rows and writes nothing: a way to check the job after a change to the
// route list or the code without waiting for the next build.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { COLUMNS, decodeLog, logBuild, logPath } from './lib.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const BASE = 'https://juicypasta.github.io/jetcalm-data/v1/';
const USER_AGENT = 'jetcalm-data/1.0 (+https://github.com/JuicyPasta/jetcalm-data)';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** GET -> bytes, with the pipeline's manners: one User-Agent, retries with backoff. */
async function get(url, tries = 5) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(60e3) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return new Uint8Array(await r.arrayBuffer());
    } catch (e) {
      last = e;
    }
    if (i < tries - 1) await sleep(3000 * (i + 1));
  }
  throw new Error(`GET failed after ${tries} tries: ${url}: ${last.message}`);
}

function option(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
}

const out = option('out', join(HERE, 'log'));
const dir = option('dir');
const base = option('base', BASE);
const now = option('now') ? Date.parse(option('now')) : Date.now();
const dry = process.argv.includes('--dry');
const routeList = JSON.parse(readFileSync(option('routes', join(HERE, 'routes.json'))));
const rules = `forecast.js ${createHash('sha256').update(readFileSync(join(HERE, 'forecast.js'))).digest('hex').slice(0, 12)}`;

const read = dir
  ? async (path) => readFileSync(join(dir, path))
  // The manifest is cached for 10 minutes by the CDN: ask past the cache.
  : (path) => get(base + path + (path === 'manifest.json' ? `?t=${Math.floor(now / 1000)}` : ''));

const result = await logBuild({
  read,
  exists: async (path) => !dry && existsSync(join(out, path)),
  // The files already written for a departure, whatever the build.
  others: async (departure) => {
    const [day, name] = logPath(departure, '').split('/');
    const prefix = name.slice(0, name.indexOf('_gen') + 4);
    if (dry || !existsSync(join(out, day))) return [];
    return readdirSync(join(out, day))
      .filter((f) => f.startsWith(prefix) && f.endsWith('.csv.gz'))
      .map((f) => decodeLog(readFileSync(join(out, day, f))).meta);
  },
  write: async (path, bytes) => {
    if (dry) return;
    mkdirSync(dirname(join(out, path)), { recursive: true });
    writeFileSync(join(out, path), bytes);
  },
  routeList,
  now,
  rules,
  log: console.log,
});
if (dry) {
  for (const file of result.written) {
    console.log(`\ndry run, not written: ${file.path}\n${COLUMNS.join(',')}`);
    for (const row of file.rows) console.log(COLUMNS.map((c) => row[c]).join(','));
  }
}
if (!result.written.length && !result.same.length && !result.failed) console.log(`build ${result.generated}: nothing new to log`);
process.exit(result.failed ? 1 : 0);
