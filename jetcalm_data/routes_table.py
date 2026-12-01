"""The route log as a ranking table: which of the logged routes had the bumpiest forecasts.

usage: python -m jetcalm_data.routes_table --from 2026-12-15 --to 2027-01-05
           [--without SOURCE ...] [--log routes/log] [--routes routes/routes.json]
           [--format md|csv|json] [--out FILE]

Reads the files the `routes` workflow wrote (ROUTES.md). Needs no tiles.

- Days are UTC days of the departure time, both ends included.
- A departure logged from several builds counts once, from the newest build.
- A sample is a departure with data for at least 80% of the flight time.
  Anything else is counted as missing. Missing is never read as calm.
- Routes are ranked by the mean headline level (0 calm .. 4 severe), then by
  the mean share of flight time at moderate or above.
- `lists` names the lists a route came from (routes.json). `--without
  turbli-2025` leaves out the routes that are only there because a turbulence
  ranking names them, so the table holds busy routes only.
"""
import argparse
import csv
import gzip
import io
import json
import sys
from datetime import date, timedelta
from pathlib import Path

LEVELS = ["calm", "light", "moderate", "strong", "severe"]
MAX_NODATA = 200           # thousandths of the flight time
COLUMNS = ["rank", "route", "cities", "km", "samples", "missing", "days", "mean_level", "peak_level",
           "days_moderate", "moderate_time_pct", "peak_edr", "lists"]


def read_log(path):
    """One log file -> (meta, rows). Rows are dicts of strings, as written."""
    lines = gzip.decompress(Path(path).read_bytes()).decode().splitlines()
    if not lines or not lines[0].startswith("# "):
        raise ValueError(f"{path}: no header line")
    meta = json.loads(lines[0][2:])
    if meta.get("v") != 1:
        raise ValueError(f"{path}: format {meta.get('v')}, this script reads 1")
    return meta, list(csv.DictReader(io.StringIO("\n".join(lines[1:]))))


def days(first, last):
    d = first
    while d <= last:
        yield d
        d += timedelta(days=1)


def load(log_dir, first, last):
    """{(route, dep): (generated, row)} from the newest build per departure, and what was read."""
    newest, files, builds, rules = {}, 0, set(), set()
    for day in days(first, last):
        for path in sorted(Path(log_dir, day.isoformat()).glob("*.csv.gz")):
            meta, rows = read_log(path)
            files += 1
            builds.add(meta["generated"])
            rules.add((meta.get("rules"), json.dumps(meta.get("thresholds"), sort_keys=True)))
            for row in rows:
                key = (row["route"], row["dep"])
                if key not in newest or meta["generated"] > newest[key][0]:
                    newest[key] = (meta["generated"], row)
    return newest, {"files": files, "builds": len(builds), "rules": sorted(map(list, rules), key=str)}


def is_sample(row):
    return row["headline"] != "" and int(row["nodata"]) <= MAX_NODATA


def table(newest, routes, without=()):
    """Ranked rows, one per route that has at least one sample; routes without one come last, unranked.

    A route is left out when every list it is on is in `without`.
    """
    by_route = {}
    for (route, _dep), (_generated, row) in newest.items():
        by_route.setdefault(route, []).append(row)
    out = []
    for r in routes["routes"]:
        lists = sorted({x["source"] for x in r.get("lists", [])})
        if lists and all(x in without for x in lists):
            continue
        rows = by_route.get(r["id"], [])
        good = [x for x in rows if is_sample(x)]
        a, b = routes["airports"][r["from"]], routes["airports"][r["to"]]
        line = {"rank": None, "route": r["id"], "cities": f"{a['city']} - {b['city']}", "km": r["km"],
                "samples": len(good), "missing": len(rows) - len(good), "days": len({x["dep"][:10] for x in good}),
                "mean_level": None, "peak_level": None, "days_moderate": None, "moderate_time_pct": None,
                "peak_edr": None, "lists": " + ".join(lists)}
        if good:
            levels = [int(x["headline"]) for x in good]
            # Share of the flight time that has data, so a gap does not dilute it.
            shares = [(int(x["moderate"]) + int(x["strong"]) + int(x["severe"])) / (1000 - int(x["nodata"]))
                      for x in good]
            line.update(
                mean_level=round(sum(levels) / len(levels), 2),
                peak_level=LEVELS[max(levels)],
                days_moderate=len({x["dep"][:10] for x in good if int(x["headline"]) >= 2}),
                moderate_time_pct=round(100 * sum(shares) / len(shares), 1),
                peak_edr=round(max(int(x["peak"]) for x in good) / 100, 2),
            )
        out.append(line)
    ranked = sorted((x for x in out if x["samples"]),
                    key=lambda x: (-x["mean_level"], -x["moderate_time_pct"], -x["days_moderate"], x["route"]))
    for i, line in enumerate(ranked):
        line["rank"] = i + 1
    return ranked + [x for x in out if not x["samples"]]


def render(rows, fmt, first, last, info):
    if fmt == "json":
        return json.dumps({"from": first.isoformat(), "to": last.isoformat(), **info, "routes": rows}, indent=1) + "\n"
    cell = lambda v: "" if v is None else str(v)
    if fmt == "csv":
        buf = io.StringIO()
        w = csv.writer(buf, lineterminator="\n")
        w.writerow(COLUMNS)
        w.writerows([cell(r[c]) for c in COLUMNS] for r in rows)
        return buf.getvalue()
    n_days = (last - first).days + 1
    head = [f"Route log {first} to {last} ({n_days} days, UTC): {info['files']} files from {info['builds']} builds, "
            f"up to {max((r['samples'] + r['missing'] for r in rows), default=0)} departures a route.",
            "A forecast, not what flights measured. Mean level: 0 calm, 1 light, 2 moderate, 3 strong, 4 severe.", ""]
    if len(info["rules"]) > 1:
        head.insert(2, f"Note: the rules or thresholds changed inside this range: {info['rules']}")
    lines = ["| " + " | ".join(COLUMNS) + " |", "|" + "---|" * len(COLUMNS)]
    lines += ["| " + " | ".join(cell(r[c]) for c in COLUMNS) + " |" for r in rows]
    return "\n".join(head + lines) + "\n"


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--from", dest="first", required=True, type=date.fromisoformat)
    ap.add_argument("--to", dest="last", required=True, type=date.fromisoformat)
    ap.add_argument("--log", default="routes/log")
    ap.add_argument("--routes", default="routes/routes.json")
    ap.add_argument("--without", nargs="+", default=[], metavar="SOURCE",
                    help="leave out routes that are only on these lists, e.g. turbli-2025")
    ap.add_argument("--format", choices=["md", "csv", "json"], default="md")
    ap.add_argument("--out")
    a = ap.parse_args(argv)
    if a.last < a.first:
        ap.error("--to is before --from")
    newest, info = load(a.log, a.first, a.last)
    if not newest:
        print(f"no log files for {a.first} to {a.last} under {a.log}", file=sys.stderr)
        return 1
    routes = json.load(open(a.routes))
    unknown = [x for x in a.without if x not in routes.get("sources", {})]
    if unknown:
        ap.error(f"no such list in {a.routes}: {', '.join(unknown)}")
    text = render(table(newest, routes, a.without), a.format, a.first, a.last, info)
    if a.out:
        Path(a.out).write_text(text)
    else:
        sys.stdout.write(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
