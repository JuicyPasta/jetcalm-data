// The route log: what the Jetcalm forecast said for a fixed list of busy
// routes, one small file per departure time and forecast build (ROUTES.md).
//
// The forecast itself is forecast.js, the same file the free web forecast
// uses: a line-by-line port of the app's Dart code. Nothing in here decides
// what a level, a headline or a share is.
import { createHash } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import * as F from './forecast.js';

export const SLOT_MS = 6 * 3600e3;
export const FORMAT_VERSION = 1;

export const COLUMNS = [
  'route', 'from', 'dep', 'min', 'headline',
  'calm', 'light', 'moderate', 'strong', 'severe', 'nodata',
  'worst_level', 'worst_start', 'worst_end', 'worst_peak',
  'peak', 'reach', 'outlook', 'storm',
];

const iso = (ms) => new Date(ms).toISOString().replace('.000Z', 'Z');
const permille = (share) => Math.round(share * 1000);

/**
 * The departure times to log for a build, as ms UTC.
 *
 * Departures are at 00, 06, 12 and 18 UTC. A build is logged for the first
 * of them that its steps cover. If no newer build has replaced it by the
 * next departure time, it is logged for that one too, and so on, so a late
 * or missing build leaves an older forecast in the log and not a hole.
 */
export function slotsFor(manifest, now) {
  if (!manifest.steps.length) return [];
  const first = manifest.steps[0].valid;
  const last = manifest.steps[manifest.steps.length - 1].valid;
  const slots = [];
  let t = Math.ceil(first / SLOT_MS) * SLOT_MS;
  if (t > last) return [];
  slots.push(t);
  for (t += SLOT_MS; t <= now && t <= last; t += SLOT_MS) slots.push(t);
  return slots;
}

/** The step files a set of flights needs, in the app's own selection. */
export function stepInfosFor(manifest, plans) {
  const seen = new Map();
  for (const plan of plans) {
    for (const info of F.stepsFor(manifest, plan.departure, plan.arrival)) seen.set(info.file, info);
  }
  return [...seen.values()].sort((a, b) => a.valid - b.valid);
}

/**
 * Which airport a route is flown from at a departure time. A route is a pair
 * of airports and stands for both directions: 00 and 12 UTC are flown from
 * the first airport to the second, 06 and 18 UTC the other way.
 */
export function originFor(route, departure) {
  return Math.round(departure / SLOT_MS) % 2 === 0 ? route.from : route.to;
}

/** A typical flight on a route: the app's estimate when no arrival is given. */
export function planFor(route, airports, departure) {
  const from = originFor(route, departure);
  const to = from === route.from ? route.to : route.from;
  return F.FlightPlan.estimated(airports[from], airports[to], departure);
}

/**
 * One row of the log: what the app would show for this flight. `grids` maps
 * a step's file to its StepGrid. Shares are in thousandths of the flight
 * time. An empty headline, peak or reach means no data, never calm. The
 * worst stretch is empty when no stretch is above calm.
 */
export function rowFor(routeId, from, plan, manifest, grids) {
  const steps = F.stepsFor(manifest, plan.departure, plan.arrival)
    .map((info) => grids.get(info.file))
    .filter(Boolean);
  const samples = F.sample(plan, steps);
  const duration = plan.durationMinutes;
  const sum = F.summarize(samples, manifest.thresholds, duration);
  const expected = samples.map((s) => s.expected).filter((v) => v !== null);
  const reach = samples.map((s) => s.couldReach).filter((v) => v !== null);
  return {
    route: routeId,
    from,
    dep: iso(plan.departure),
    min: Math.round(duration),
    headline: sum.headline ?? '',
    calm: permille(sum.shares[0]),
    light: permille(sum.shares[1]),
    moderate: permille(sum.shares[2]),
    strong: permille(sum.shares[3]),
    severe: permille(sum.shares[4]),
    nodata: permille(sum.noDataShare),
    worst_level: sum.worst ? sum.worst.level : '',
    worst_start: sum.worst ? Math.round(sum.worst.start) : '',
    worst_end: sum.worst ? Math.round(sum.worst.end) : '',
    worst_peak: sum.worst ? sum.worst.peak : '',
    peak: expected.length ? Math.max(...expected) : '',
    reach: reach.length ? Math.max(...reach) : '',
    outlook: expected.length ? permille(F.outlookShare(samples)) : '',
    storm: sum.stormAt === null ? 0 : 1,
  };
}

/** The file body: a `#` line of JSON about the build, then CSV. */
export function encodeLog(meta, rows) {
  const lines = [`# ${JSON.stringify(meta)}`, COLUMNS.join(',')];
  for (const row of rows) lines.push(COLUMNS.map((c) => row[c]).join(','));
  return gzipSync(Buffer.from(lines.join('\n') + '\n'), { level: 9 });
}

export function decodeLog(buffer) {
  const lines = gunzipSync(buffer).toString().split('\n').filter(Boolean);
  const meta = JSON.parse(lines[0].slice(2));
  const columns = lines[1].split(',');
  const rows = lines.slice(2).map((line) => {
    const cells = line.split(',');
    return Object.fromEntries(columns.map((c, i) => [c, cells[i]]));
  });
  return { meta, columns, rows };
}

/** Path of the log file for a departure and a build, under the log folder. */
export function logPath(departure, generated) {
  const dep = iso(departure);
  const build = generated.replace(/[-:]/g, '');
  return `${dep.slice(0, 10)}/dep${dep.slice(11, 13)}${dep.slice(14, 16)}_gen${build}.csv.gz`;
}

/** A step file's bytes as a StepGrid (Pages may or may not have gunzipped it). */
export function gridFrom(info, spec, bytes) {
  const raw = bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes) : bytes;
  return new F.StepGrid(info, spec, new Uint8Array(raw.buffer, raw.byteOffset, raw.length));
}

/**
 * What decides a file's rows: the step files read, the forecast code, the
 * thresholds and the route list. Two builds with the same of all four give
 * the same rows for a departure. That happens every cycle: the feed is
 * rebuilt when the GFS run arrives and again when the WAFS run does, and a
 * rebuild for a new GFS run leaves the first two days' step files as they
 * were.
 */
export function inputsOf(meta) {
  return JSON.stringify([meta.v, meta.steps ?? null, meta.rules, meta.thresholds, meta.list ?? null]);
}

/** A short id of the route list: the SHA-256 of its routes and their airports' positions, cut to 12. */
export function listId(routeList) {
  const at = (code) => [routeList.airports[code].lat, routeList.airports[code].lon];
  const text = JSON.stringify(routeList.routes.map((r) => [r.id, at(r.from), at(r.to)]));
  return createHash('sha256').update(text).digest('hex').slice(0, 12);
}

/**
 * Logs every departure time the current build is due for and has no file
 * for yet. `read(path)` returns the bytes of a path under the feed's v1/;
 * `exists(path)` and `write(path, bytes)` work under the log folder;
 * `others(departure)` returns the header objects of the files already
 * there for that departure. A build whose rows would be the same as a file
 * already there (see inputsOf) is not written again.
 * A step file that cannot be read stops that departure time with nothing
 * written, so the next run tries again: a failed download is never logged
 * as missing data.
 */
export async function logBuild({ read, exists, write, others = async () => [], routeList, now, rules, log = () => {} }) {
  const raw = JSON.parse(Buffer.from(await read('manifest.json')).toString());
  if (typeof raw.generated !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(raw.generated)) {
    throw new Error(`manifest has no usable generated time: ${raw.generated}`);
  }
  const manifest = F.parseManifest(raw);
  const grids = new Map();
  const written = [];
  const same = [];
  const list = listId(routeList);
  let failed = 0;
  for (const departure of slotsFor(manifest, now)) {
    const path = logPath(departure, raw.generated);
    if (await exists(path)) continue;
    const plans = routeList.routes.map((r) => [r, planFor(r, routeList.airports, departure)]);
    const infos = stepInfosFor(manifest, plans.map((p) => p[1]));
    const inputs = { v: FORMAT_VERSION, steps: infos.map((i) => i.file), rules, thresholds: manifest.thresholds, list };
    const twin = (await others(departure)).find((meta) => inputsOf(meta) === inputsOf(inputs));
    if (twin) {
      same.push({ departure: iso(departure), generated: twin.generated });
      log(`departure ${iso(departure)} from build ${raw.generated}: same rows as build ${twin.generated}, not written again`);
      continue;
    }
    try {
      for (const info of infos) {
        if (!grids.has(info.file)) grids.set(info.file, gridFrom(info, manifest.grid, await read(info.file)));
      }
    } catch (e) {
      failed++;
      log(`departure ${iso(departure)}: not logged, a step file could not be read (${e.message})`);
      continue;
    }
    const rows = plans.map(([r, plan]) => rowFor(r.id, originFor(r, departure), plan, manifest, grids));
    const meta = {
      v: FORMAT_VERSION,
      dep: iso(departure),
      generated: raw.generated,
      wafs_run: raw.wafs_run ?? null,
      gfs_run: raw.gfs_run ?? null,
      thresholds: manifest.thresholds,
      first_valid: iso(manifest.steps[0].valid),
      routes: rows.length,
      with_data: rows.filter((r) => r.headline !== '').length,
      rules,
      list,
      steps: inputs.steps,
      logged: iso(Math.floor(now / 1000) * 1000),
    };
    if (Array.isArray(raw.problems) && raw.problems.length) meta.problems = raw.problems;
    await write(path, encodeLog(meta, rows));
    written.push({ path, meta, rows });
    log(`departure ${meta.dep} from build ${meta.generated}: ${meta.routes} routes, ${meta.with_data} with data -> ${path}`);
  }
  return { generated: raw.generated, written, same, failed };
}
