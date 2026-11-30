// The route log must say what the app says. Three checks, all on the app's
// own fixture (the published run of 2026-11-22 18Z, copied from the app's
// assets/fixtures/tiles and test/fixtures/tiles_extra):
//
// 1. forecast.js is the web forecast's port, byte for byte.
// 2. That port gives the values the app's Dart code gives (dart-reference.json
//    is the output of the Dart code itself, five whole flights).
// 3. The app's golden test (test/forecast/golden_fixture_test.dart, JFK to
//    LHR on the evening of 23 November 2026) gives the same headline and
//    shares here, as a row of the log.
//
// Run: node --test routes/test/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import * as F from '../forecast.js';
import { gridFrom, rowFor } from '../lib.mjs';

const here = (path) => new URL(path, import.meta.url);
const fixture = (path) => readFileSync(here(`./fixtures/app/${path}`));
const json = (path) => JSON.parse(fixture(path));

const ref = json('dart-reference.json');
const expected = json('expected.json');
const airports = json('airports.json');
const manifest = F.parseManifest(json('manifest.json'));
const close = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg}: ${a} vs ${b}`);

const load = (info) => (existsSync(here(`./fixtures/app/${info.file}`))
  ? gridFrom(info, manifest.grid, fixture(info.file))
  : null);
const grids = new Map(manifest.steps.map((info) => [info.file, load(info)]).filter(([, g]) => g));

test('forecast.js is the web forecast port, unchanged', () => {
  // juicypasta.github.io, jetcalm/turbulence-forecast/forecast.js at commit 5b27120.
  // If the port changes there, copy it again and update this hash; the two
  // tests below then say whether the log still matches the app.
  const sha = createHash('sha256').update(readFileSync(here('../forecast.js'))).digest('hex');
  assert.equal(sha, '43b3fa3c52acd4f8ad763022325f3b080757b838b618d32a8a7d7f109ec58e75');
});

test('the fixture is the published run and all six step files are here', () => {
  assert.equal(new Date(manifest.generated).toISOString(), '2026-11-23T03:10:00.000Z');
  assert.equal(expected.manifest_generated, '2026-11-23T03:10:00Z');
  assert.equal(manifest.steps.length, 27);
  assert.equal(grids.size, 6);
});

test('the decoder reads the cells the pipeline wrote (expected.json)', () => {
  let points = 0;
  for (const file of expected.files) {
    const grid = grids.get(file.file);
    assert.ok(grid, file.file);
    for (const [layer, want] of Object.entries(file.layer_stats)) {
      const data = grid.layers.get(layer);
      let max = 0;
      let sum = 0;
      let ge15 = 0;
      for (const v of data) {
        if (v > max) max = v;
        sum += v;
        if (v >= 15) ge15++;
      }
      assert.deepEqual({ max, sum, cells_ge_15: ge15 }, { max: want.max, sum: want.sum, cells_ge_15: want.cells_ge_15 }, `${file.file} ${layer}`);
    }
    for (const p of file.points) {
      assert.equal(manifest.grid.rowOf(p.lat), p.row, `${p.name} row`);
      assert.equal(manifest.grid.colOf(p.lon), p.col, `${p.name} col`);
      for (const [layer, value] of Object.entries(p.values)) {
        assert.equal(grid.valueAt(layer, p.lat, p.lon) ?? F.NO_DATA, value, `${file.file} ${p.name} ${layer}`);
        points++;
      }
    }
  }
  assert.ok(points >= 100, `${points} point values checked`);
});

test('whole forecasts match the app (Dart reference, five flights)', () => {
  const phases = ['climb', 'cruise', 'descent'];
  let checked = 0;
  for (const f of ref.flights) {
    const name = `${f.from}-${f.to} ${f.dep}`;
    const plan = F.FlightPlan.estimated(airports[f.from], airports[f.to], Date.parse(f.dep));
    assert.equal(new Date(plan.arrival).toISOString(), f.arr, `${name} arrival`);
    assert.equal(plan.durationMinutes, f.duration);
    const infos = F.stepsFor(manifest, plan.departure, plan.arrival);
    assert.deepEqual(infos.map((i) => i.file), f.steps_for, `${name} steps`);
    const steps = infos.map((i) => grids.get(i.file)).filter(Boolean);
    assert.deepEqual(steps.map((s) => s.info.file), f.steps_loaded, `${name} steps loaded`);
    const samples = F.sample(plan, steps);
    assert.equal(samples.length, f.samples.length, `${name} samples`);
    samples.forEach((s, i) => {
      const w = f.samples[i];
      close(s.lat, w[0], 0.0006, `${name} #${i} lat`);
      close(s.lon, w[1], 0.0006, `${name} #${i} lon`);
      close(s.minutes, w[2], 0.06, `${name} #${i} minutes`);
      assert.equal(s.phase, phases[w[3]], `${name} #${i} phase`);
      assert.equal(s.expected, w[4], `${name} #${i} expected`);
      assert.equal(s.couldReach, w[5], `${name} #${i} could reach`);
      assert.equal(s.outlook ? 1 : 0, w[6], `${name} #${i} outlook`);
      assert.equal(s.storm ? 1 : 0, w[7], `${name} #${i} storm`);
      checked++;
    });
    const sum = F.summarize(samples, manifest.thresholds, plan.durationMinutes);
    assert.equal(sum.headline === null ? null : F.LEVELS[sum.headline], f.summary.headline, `${name} headline`);
    close(sum.noDataShare, f.summary.gap, 1e-9, `${name} gap`);
    F.LEVELS.forEach((l, i) => close(sum.shares[i], f.summary.shares[l], 1e-9, `${name} share ${l}`));
    if (f.summary.worst === null) assert.equal(sum.worst, null);
    else {
      assert.equal(F.LEVELS[sum.worst.level], f.summary.worst.level, `${name} worst level`);
      close(sum.worst.start, f.summary.worst.start, 1e-9, `${name} worst start`);
      close(sum.worst.end, f.summary.worst.end, 1e-9, `${name} worst end`);
      assert.equal(sum.worst.peak, f.summary.worst.peak, `${name} worst peak`);
    }

    // The same flight as a row of the log.
    const row = rowFor(`${f.from}-${f.to}`, f.from, plan, manifest, grids);
    assert.equal(row.headline === '' ? null : F.LEVELS[row.headline], f.summary.headline, `${name} row headline`);
    F.LEVELS.forEach((l) => assert.equal(row[l], Math.round(f.summary.shares[l] * 1000), `${name} row ${l}`));
    assert.equal(row.nodata, Math.round(f.summary.gap * 1000), `${name} row nodata`);
  }
  assert.ok(checked > 400, `${checked} samples checked`);
});

test("the app's golden test: JFK to LHR on the evening of 23 November 2026", () => {
  // Numbers from Jetcalm/test/forecast/golden_fixture_test.dart.
  const plan = new F.FlightPlan({
    origin: airports.JFK,
    destination: airports.LHR,
    departure: Date.parse('2026-11-23T23:30:00Z'), // 18:30 in New York
    arrival: Date.parse('2026-11-24T06:25:00Z'), // 06:25 in London
  });
  assert.equal(plan.durationMinutes, 415);
  const infos = F.stepsFor(manifest, plan.departure, plan.arrival);
  assert.deepEqual(infos.map((i) => i.file), ['f027', 'f030', 'f033', 'f036', 'f039'].map((f) => `2026112218/${f}.bin.gz`));
  const samples = F.sample(plan, infos.map((i) => grids.get(i.file)));
  const sum = F.summarize(samples, manifest.thresholds, plan.durationMinutes);
  const line = sum.expected
    .map((s) => `${s.level === null ? 'gap' : F.LEVELS[s.level]}:${Math.round(s.start)}-${Math.round(s.end)}`)
    .join(' ');
  assert.equal(
    line,
    'calm:0-95 light:95-99 calm:99-144 light:144-151 calm:151-204 '
    + 'light:204-208 calm:208-230 light:230-271 calm:271-275 light:275-305 '
    + 'calm:305-372 light:372-413 calm:413-415',
  );
  assert.equal(samples.length, 112);
  assert.equal(F.LEVELS[sum.headline], 'light');
  assert.equal(F.LEVELS[sum.worst.level], 'light');
  close(sum.worst.start, 372, 1, 'worst start');
  close(sum.worst.end, 413, 1, 'worst end');
  assert.equal(sum.stronger, null);
  close(sum.stormAt, 381.4, 0.1, 'storm');
  close(sum.shares[0], 0.694, 0.001, 'calm share');
  close(sum.shares[1], 0.306, 0.001, 'light share');
  assert.equal(sum.shares[2] + sum.shares[3] + sum.shares[4], 0);
  assert.equal(sum.noDataShare, 0);
  assert.equal(F.outlookShare(samples), 0);

  // And as the log would store it.
  const row = rowFor('JFK-LHR', 'JFK', plan, manifest, grids);
  assert.deepEqual(
    { headline: row.headline, calm: row.calm, light: row.light, moderate: row.moderate, strong: row.strong, severe: row.severe, nodata: row.nodata },
    { headline: 1, calm: 694, light: 306, moderate: 0, strong: 0, severe: 0, nodata: 0 },
  );
  assert.deepEqual(
    { min: row.min, worst_level: row.worst_level, worst_start: row.worst_start, worst_end: row.worst_end, outlook: row.outlook, storm: row.storm },
    { min: 415, worst_level: 1, worst_start: 372, worst_end: 413, outlook: 0, storm: 1 },
  );
});
