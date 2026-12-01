// The job around the forecast: which departure times a build is logged for,
// what a file holds, and that missing data stays missing.
// Run: node --test routes/test/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import * as F from '../forecast.js';
import { COLUMNS, decodeLog, logBuild, logPath, originFor, planFor, slotsFor } from '../lib.mjs';

const H = 3600e3;
const at = (iso) => Date.parse(iso);
const CELLS = 301 * 720;
const WAFS = ['cruise_mid', 'cruise_max', 'low_max', 'cb'];
const routeList = JSON.parse(readFileSync(new URL('../routes.json', import.meta.url)));

/** A feed in memory: 3-hourly steps from `first`, every layer `value`. */
function feed({ generated, first, steps = 15, value = 0, missing = [] }) {
  const files = new Map();
  const list = [];
  for (let i = 0; i < steps; i++) {
    const file = `run/f${String(6 + 3 * i).padStart(3, '0')}.bin.gz`;
    list.push({ valid: new Date(at(first) + 3 * H * i).toISOString().replace('.000Z', 'Z'), kind: 'wafs', file, layers: WAFS });
    if (!missing.includes(file)) files.set(file, gzipSync(Buffer.alloc(CELLS * 4, value)));
  }
  files.set('manifest.json', Buffer.from(JSON.stringify({
    version: 1, generated, wafs_run: '2026120100', gfs_run: '2026120100', steps: list,
    grid: { rows: 301, cols: 720, lat0: 75, lon0: -180, dlat: -0.5, dlon: 0.5 },
    thresholds: { light: 15, moderate: 22, strong: 34, severe: 45 }, min_build: 1,
  })));
  return files;
}

function harness(files, out = new Map()) {
  return {
    out,
    args: {
      others: async (departure) => [...out.entries()]
        .filter(([path]) => path.startsWith(logPath(departure, '').replace(/_gen.*$/, '_gen')))
        .map(([, bytes]) => decodeLog(bytes).meta),
      read: async (path) => {
        if (!files.has(path)) throw new Error(`404 ${path}`);
        return files.get(path);
      },
      exists: async (path) => out.has(path),
      write: async (path, bytes) => out.set(path, bytes),
      routeList,
      rules: 'test',
    },
  };
}

test('the route list is fixed, sorted and complete', () => {
  assert.equal(routeList.routes.length, 171);
  // 154 busy routes, and 17 that are only here because a turbulence ranking names them.
  const only = (source) => routeList.routes.filter((r) => r.lists.every((l) => l.source === source)).length;
  assert.equal(only('turbli-2025'), 17);
  assert.equal(routeList.routes.filter((r) => r.lists.some((l) => l.source !== 'turbli-2025')).length, 154);
  const ids = routeList.routes.map((r) => r.id);
  assert.deepEqual(ids, [...new Set(ids)].sort());
  for (const r of routeList.routes) {
    assert.equal(r.id, `${r.from}-${r.to}`);
    assert.ok(r.from < r.to, r.id);
    for (const code of [r.from, r.to]) {
      const a = routeList.airports[code];
      assert.ok(a && Math.abs(a.lat) <= 90 && Math.abs(a.lon) <= 180, `${r.id} ${code}`);
    }
    assert.ok(r.lists.length && r.lists.every((l) => routeList.sources[l.source]), `${r.id} source`);
    assert.equal(r.km, Math.round(F.distanceKm(routeList.airports[r.from], routeList.airports[r.to])), `${r.id} km`);
  }
});

test('a build is logged for the first 00/06/12/18 UTC departure its steps cover', () => {
  const m = (first, n = 15) => ({ steps: Array.from({ length: n }, (_, i) => ({ valid: at(first) + 3 * H * i })) });
  const iso = (list) => list.map((t) => new Date(t).toISOString().slice(0, 16));
  // The usual case: built at 23:25, first step 00:00, seen at 23:40.
  assert.deepEqual(iso(slotsFor(m('2026-12-01T00:00:00Z'), at('2026-11-30T23:40:00Z'))), ['2026-12-01T00:00']);
  // Still the newest build five hours later: nothing more is due.
  assert.deepEqual(iso(slotsFor(m('2026-12-01T00:00:00Z'), at('2026-12-01T05:59:00Z'))), ['2026-12-01T00:00']);
  // The next build is late: this one is logged for 06:00 too, then 12:00.
  assert.deepEqual(iso(slotsFor(m('2026-12-01T00:00:00Z'), at('2026-12-01T06:00:00Z'))), ['2026-12-01T00:00', '2026-12-01T06:00']);
  assert.deepEqual(iso(slotsFor(m('2026-12-01T00:00:00Z'), at('2026-12-01T13:10:00Z'))),
    ['2026-12-01T00:00', '2026-12-01T06:00', '2026-12-01T12:00']);
  // Never past the last step.
  assert.equal(slotsFor(m('2026-12-01T00:00:00Z', 3), at('2026-12-09T00:00:00Z')).length, 2);
  // A first step off the grid rounds up to the next departure time.
  assert.deepEqual(iso(slotsFor(m('2026-12-01T03:00:00Z'), at('2026-12-01T02:00:00Z'))), ['2026-12-01T06:00']);
  assert.deepEqual(slotsFor({ steps: [] }, 0), []);
});

test('a route is flown one way at 00 and 12 UTC and the other way at 06 and 18', () => {
  const r = { id: 'JFK-LHR', from: 'JFK', to: 'LHR' };
  assert.equal(originFor(r, at('2026-12-01T00:00:00Z')), 'JFK');
  assert.equal(originFor(r, at('2026-12-01T06:00:00Z')), 'LHR');
  assert.equal(originFor(r, at('2026-12-01T12:00:00Z')), 'JFK');
  assert.equal(originFor(r, at('2026-12-01T18:00:00Z')), 'LHR');
  const airports = { JFK: { lat: 40.6394, lon: -73.7793 }, LHR: { lat: 51.4707, lon: -0.4599 } };
  const back = planFor(r, airports, at('2026-12-01T06:00:00Z'));
  assert.deepEqual(back.origin, airports.LHR);
  assert.equal(back.durationMinutes, 430); // the app's estimate: 5,540 km / 830 km/h + 30 min, to 5 min
});

test('one file per departure and build; a second run writes nothing', async () => {
  const files = feed({ generated: '2026-11-30T23:25:07Z', first: '2026-12-01T00:00:00Z', value: 25 });
  const { out, args } = harness(files);
  const first = await logBuild({ ...args, now: at('2026-11-30T23:41:00Z') });
  assert.equal(first.failed, 0);
  assert.deepEqual([...out.keys()], ['2026-12-01/dep0000_gen20261130T232507Z.csv.gz']);
  assert.equal(logPath(at('2026-12-01T00:00:00Z'), '2026-11-30T23:25:07Z'), [...out.keys()][0]);

  const { meta, columns, rows } = decodeLog(out.get('2026-12-01/dep0000_gen20261130T232507Z.csv.gz'));
  assert.deepEqual(columns, COLUMNS);
  assert.equal(meta.v, 1);
  assert.equal(meta.generated, '2026-11-30T23:25:07Z');
  assert.equal(meta.dep, '2026-12-01T00:00:00Z');
  assert.equal(meta.wafs_run, '2026120100');
  assert.deepEqual(meta.thresholds, { light: 15, moderate: 22, strong: 34, severe: 45 });
  assert.equal(meta.routes, routeList.routes.length);
  assert.equal(rows.length, routeList.routes.length);
  // Every cell is 25 (moderate), inside the grid: every flight is moderate
  // from take-off to landing, except where the route leaves the grid.
  const jfk = rows.find((r) => r.route === 'JFK-LHR');
  assert.deepEqual(jfk, {
    route: 'JFK-LHR', from: 'JFK', dep: '2026-12-01T00:00:00Z', min: '430', headline: '2',
    calm: '0', light: '0', moderate: '1000', strong: '0', severe: '0', nodata: '0',
    worst_level: '2', worst_start: '0', worst_end: '430', worst_peak: '25',
    peak: '25', reach: '25', outlook: '0', storm: '0',
  });
  for (const r of rows) {
    assert.equal(Number(r.moderate) + Number(r.nodata), 1000, r.route);
    assert.equal(r.calm, '0', r.route);
  }

  const again = await logBuild({ ...args, now: at('2026-12-01T03:00:00Z') });
  assert.equal(again.written.length, 0);
  assert.equal(out.size, 1);

  // No newer build by 06:00: the same build is logged for that departure,
  // flown the other way.
  const late = await logBuild({ ...args, now: at('2026-12-01T06:41:00Z') });
  assert.deepEqual(late.written.map((w) => w.path), ['2026-12-01/dep0600_gen20261130T232507Z.csv.gz']);
  assert.equal(decodeLog(out.get(late.written[0].path)).rows.find((r) => r.route === 'JFK-LHR').from, 'LHR');
});

test('missing data is written as missing, never as calm', async () => {
  // A feed whose only steps are a day after the departure: no step is
  // within 3 hours of any moment of a short flight.
  const files = feed({ generated: '2026-11-30T23:25:07Z', first: '2026-12-01T00:00:00Z', steps: 1 });
  const manifest = JSON.parse(files.get('manifest.json').toString());
  manifest.steps.push({ ...manifest.steps[0], valid: '2026-12-02T00:00:00Z', file: 'run/f030.bin.gz' });
  files.set('manifest.json', Buffer.from(JSON.stringify(manifest)));
  files.set('run/f030.bin.gz', files.get('run/f006.bin.gz'));
  const { out, args } = harness(files);
  await logBuild({ ...args, now: at('2026-11-30T23:41:00Z') });
  const { meta, rows } = decodeLog([...out.values()][0]);
  // Los Angeles to Sydney takes 15 hours: only its first 3 hours have a step.
  const long = rows.find((r) => r.route === 'LAX-SYD');
  assert.equal(long.headline, '0');
  assert.ok(Number(long.nodata) > 750 && Number(long.calm) < 250 && Number(long.calm) + Number(long.nodata) === 1000, JSON.stringify(long));
  // A cell of 255 is no data too.
  const blank = feed({ generated: '2026-11-30T23:25:07Z', first: '2026-12-01T00:00:00Z', value: 255 });
  const h2 = harness(blank);
  await logBuild({ ...h2.args, now: at('2026-11-30T23:41:00Z') });
  const empty = decodeLog([...h2.out.values()][0]);
  assert.equal(empty.meta.with_data, 0);
  for (const r of empty.rows) {
    assert.deepEqual([r.headline, r.calm, r.nodata, r.peak, r.worst_level], ['', '0', '1000', '', ''], r.route);
  }
  assert.ok(meta.with_data > 0);
});

test('a step file that cannot be read stops the departure: nothing is written', async () => {
  const files = feed({ generated: '2026-11-30T23:25:07Z', first: '2026-12-01T00:00:00Z', missing: ['run/f012.bin.gz'] });
  const { out, args } = harness(files);
  const result = await logBuild({ ...args, now: at('2026-11-30T23:41:00Z') });
  assert.equal(result.failed, 1);
  assert.equal(out.size, 0);
});

test('the command: a run writes the file, a dry run prints the rows and writes nothing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'route-log-'));
  for (const [path, bytes] of feed({ generated: '2026-11-30T23:25:07Z', first: '2026-12-01T00:00:00Z', value: 25 })) {
    mkdirSync(dirname(join(dir, 'v1', path)), { recursive: true });
    writeFileSync(join(dir, 'v1', path), bytes);
  }
  const run = (...more) => execFileSync(process.execPath, [
    new URL('../log.mjs', import.meta.url).pathname,
    '--dir', join(dir, 'v1'), '--out', join(dir, 'log'), '--now', '2026-11-30T23:41:00Z', ...more,
  ]).toString();

  const dry = run('--dry');
  assert.ok(!existsSync(join(dir, 'log')), 'a dry run writes nothing');
  assert.match(dry, /dry run, not written: 2026-12-01\/dep0000_gen20261130T232507Z\.csv\.gz/);
  assert.match(dry, /^MDZ-SCL,MDZ,2026-12-01T00:00:00Z,45,2,0,0,1000,/m);
  assert.equal(dry.split('\n').filter((l) => /^[A-Z]{3}-[A-Z]{3},/.test(l)).length, routeList.routes.length);

  assert.match(run(), /171 routes, 171 with data -> 2026-12-01\/dep0000/);
  assert.deepEqual(readdirSync(join(dir, 'log', '2026-12-01')), ['dep0000_gen20261130T232507Z.csv.gz']);
  assert.match(run(), /nothing new to log/);
  // A dry run after that still computes and prints, and leaves the file alone.
  assert.match(run('--dry'), /dry run, not written/);
  assert.equal(readdirSync(join(dir, 'log', '2026-12-01')).length, 1);
});

test('a rebuild that leaves the step files as they were is not logged again', async () => {
  // The feed is rebuilt when the GFS run arrives and again when the WAFS run
  // does. The first keeps the step files of the first two days: same rows.
  const first = feed({ generated: '2026-11-30T23:25:07Z', first: '2026-12-01T00:00:00Z', value: 25 });
  const { out, args } = harness(first);
  await logBuild({ ...args, now: at('2026-11-30T23:41:00Z') });
  assert.equal(out.size, 1);
  const meta = decodeLog([...out.values()][0]).meta;
  assert.equal(meta.steps[0], 'run/f006.bin.gz');
  assert.ok(meta.steps.length >= 6 && /^[0-9a-f]{12}$/.test(meta.list), JSON.stringify(meta));

  const rebuilt = new Map(first);
  const manifest = JSON.parse(first.get('manifest.json').toString());
  rebuilt.set('manifest.json', Buffer.from(JSON.stringify({ ...manifest, generated: '2026-12-01T04:35:17Z', gfs_run: '2026120106' })));
  const again = await logBuild({ ...args, read: async (path) => rebuilt.get(path), now: at('2026-12-01T04:48:00Z') });
  assert.equal(again.written.length, 0);
  assert.deepEqual(again.same, [{ departure: '2026-12-01T00:00:00Z', generated: '2026-11-30T23:25:07Z' }]);
  assert.equal(out.size, 1);

  // No newer build by 06:00: the rebuilt one is logged for that departure, which has no file yet.
  const late = await logBuild({ ...args, read: async (path) => rebuilt.get(path), now: at('2026-12-01T06:10:00Z') });
  assert.deepEqual(late.written.map((w) => w.path), ['2026-12-01/dep0600_gen20261201T043517Z.csv.gz']);

  // New step files (a new WAFS run), a longer route list, other thresholds or other rules: logged.
  const wafs = new Map();
  for (const [path, bytes] of feed({ generated: '2026-12-01T05:25:00Z', first: '2026-12-01T00:00:00Z', value: 25 })) {
    wafs.set(path.replace('run/', 'run2/'), bytes);
  }
  wafs.set('manifest.json', Buffer.from(wafs.get('manifest.json').toString().replaceAll('run/', 'run2/')));
  const newRun = await logBuild({ ...args, read: async (path) => wafs.get(path), now: at('2026-12-01T05:40:00Z') });
  assert.deepEqual(newRun.written.map((w) => w.path), ['2026-12-01/dep0000_gen20261201T052500Z.csv.gz']);

  const shorter = { ...routeList, routes: routeList.routes.slice(0, 150) };
  const h2 = harness(first);
  await logBuild({ ...h2.args, routeList: shorter, now: at('2026-11-30T23:41:00Z') });
  const grown = await logBuild({ ...h2.args, read: async (path) => rebuilt.get(path), now: at('2026-12-01T04:48:00Z') });
  assert.equal(grown.written.length, 1, 'the list grew: the rebuild is logged');
  const other = await logBuild({ ...h2.args, rules: 'other code', read: async (path) => rebuilt.get(path), now: at('2026-12-01T04:48:00Z') });
  assert.equal(other.written.length, 0, 'already written for this build');

  // A file from before this rule (no steps in its header) never counts as the same.
  const h3 = harness(first);
  h3.args.others = async () => [{ v: 1, generated: 'old', rules: 'test', thresholds: manifest.thresholds }];
  assert.equal((await logBuild({ ...h3.args, now: at('2026-11-30T23:41:00Z') })).written.length, 1);
});
