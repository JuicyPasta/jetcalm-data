import csv
import gzip
import io
import json
from datetime import date
from pathlib import Path

from conftest import FIXTURES
from jetcalm_data import routes_table

ROOT = Path(__file__).resolve().parent.parent
HEADER = ("route,from,dep,min,headline,calm,light,moderate,strong,severe,nodata,"
          "worst_level,worst_start,worst_end,worst_peak,peak,reach,outlook,storm")
ROUTES = {
    "sources": {"busy": {}, "bumpy": {}},
    "airports": {c: {"city": c.title(), "lat": 0, "lon": 0} for c in ("AAA", "BBB", "CCC", "DDD")},
    "routes": [{"id": "AAA-BBB", "from": "AAA", "to": "BBB", "km": 1000, "lists": [{"source": "busy"}]},
               {"id": "AAA-CCC", "from": "AAA", "to": "CCC", "km": 2000, "lists": [{"source": "bumpy"}]},
               {"id": "CCC-DDD", "from": "CCC", "to": "DDD", "km": 9000,
                "lists": [{"source": "busy"}, {"source": "bumpy"}]}],
}


def row(route, dep, headline, shares=(1000, 0, 0, 0, 0), nodata=0, peak=10):
    return f"{route},{route[:3]},{dep},100,{headline},{','.join(map(str, shares))},{nodata},,,,,{peak},{peak},0,0"


def write(log, dep, generated, rows):
    meta = {"v": 1, "dep": dep, "generated": generated, "thresholds": {"light": 15}, "rules": "test"}
    name = f"dep{dep[11:13]}{dep[14:16]}_gen{generated.replace('-', '').replace(':', '')}.csv.gz"
    path = Path(log, dep[:10], name)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(gzip.compress(("\n".join(["# " + json.dumps(meta), HEADER, *rows]) + "\n").encode()))


def build(tmp_path):
    d1, d2, d3 = "2026-12-15T00:00:00Z", "2026-12-15T06:00:00Z", "2026-12-16T00:00:00Z"
    write(tmp_path, d1, "2026-12-14T23:25:00Z", [
        row("AAA-BBB", d1, 2, (500, 300, 200, 0, 0), peak=30),
        row("AAA-CCC", d1, 1, (800, 200, 0, 0, 0), peak=18),
        row("CCC-DDD", d1, "", (0, 0, 0, 0, 0), nodata=1000, peak=""),
    ])
    # 06:00 was logged from the old build first, then from a newer one: the newer one counts.
    write(tmp_path, d2, "2026-12-14T23:25:00Z", [
        row("AAA-BBB", d2, 3, (0, 0, 0, 1000, 0), peak=40),
        row("AAA-CCC", d2, 0),
        row("CCC-DDD", d2, 0, (700, 0, 0, 0, 0), nodata=300),
    ])
    write(tmp_path, d2, "2026-12-15T05:25:00Z", [
        row("AAA-BBB", d2, 0),
        row("AAA-CCC", d2, 2, (400, 0, 600, 0, 0), peak=25),
        row("CCC-DDD", d2, 0, (700, 0, 0, 0, 0), nodata=300),
    ])
    write(tmp_path, d3, "2026-12-15T23:25:00Z", [
        row("AAA-BBB", d3, 2, (400, 0, 300, 0, 0), nodata=100 + 200, peak=30),   # 30% gap: missing
        row("AAA-CCC", d3, 4, (0, 0, 0, 0, 800), nodata=200, peak=50),            # 20% gap: still a sample
        row("CCC-DDD", d3, "", (0, 0, 0, 0, 0), nodata=1000, peak=""),
    ])
    # Outside the range.
    write(tmp_path, "2026-12-17T00:00:00Z", "2026-12-16T23:25:00Z", [row("AAA-BBB", "2026-12-17T00:00:00Z", 4)])


def test_table_newest_build_wins_and_missing_is_not_calm(tmp_path):
    build(tmp_path)
    newest, info = routes_table.load(tmp_path, date(2026, 12, 15), date(2026, 12, 16))
    assert info["files"] == 4 and info["builds"] == 3
    rows = {r["route"]: r for r in routes_table.table(newest, ROUTES)}

    c = rows["AAA-CCC"]                       # headlines 1, 2 (newer build), 4
    assert (c["rank"], c["samples"], c["missing"], c["days"]) == (1, 3, 0, 2)
    assert c["mean_level"] == 2.33 and c["peak_level"] == "severe" and c["days_moderate"] == 2
    assert c["moderate_time_pct"] == round(100 * (0 + 0.6 + 800 / 800) / 3, 1)   # the gap is left out of the share
    assert c["peak_edr"] == 0.5

    b = rows["AAA-BBB"]                       # 2, then 0 from the newer build; the third has a 30% gap
    assert (b["rank"], b["samples"], b["missing"], b["days"]) == (2, 2, 1, 1)
    assert b["mean_level"] == 1.0 and b["peak_level"] == "moderate" and b["days_moderate"] == 1
    assert b["moderate_time_pct"] == 10.0

    d = rows["CCC-DDD"]                       # never enough data: listed, not ranked, not calm
    assert (d["rank"], d["samples"], d["missing"]) == (None, 0, 3)
    assert d["mean_level"] is None and d["peak_level"] is None and d["days_moderate"] is None
    assert (c["lists"], b["lists"], d["lists"]) == ("bumpy", "busy", "bumpy + busy")


def test_without_a_list_drops_the_routes_that_are_only_on_it(tmp_path, capsys):
    build(tmp_path)
    newest, _ = routes_table.load(tmp_path, date(2026, 12, 15), date(2026, 12, 16))
    rows = routes_table.table(newest, ROUTES, without=["bumpy"])
    # AAA-CCC is only on the bumpy list: gone. CCC-DDD is on both: stays. The rest moves up.
    assert [(r["route"], r["rank"]) for r in rows] == [("AAA-BBB", 1), ("CCC-DDD", None)]
    assert [r["route"] for r in routes_table.table(newest, ROUTES, without=["busy", "bumpy"])] == []

    routes = tmp_path / "routes.json"
    routes.write_text(json.dumps(ROUTES))
    args = ["--from", "2026-12-15", "--to", "2026-12-16", "--log", str(tmp_path), "--routes", str(routes)]
    assert routes_table.main(args + ["--without", "bumpy", "--format", "csv"]) == 0
    assert [r["route"] for r in csv.DictReader(io.StringIO(capsys.readouterr().out))] == ["AAA-BBB", "CCC-DDD"]
    try:
        routes_table.main(args + ["--without", "nope"])
        assert False, "an unknown list must be refused"
    except SystemExit as e:
        assert e.code == 2


def test_formats_and_command(tmp_path, capsys):
    build(tmp_path)
    routes = tmp_path / "routes.json"
    routes.write_text(json.dumps(ROUTES))
    args = ["--from", "2026-12-15", "--to", "2026-12-16", "--log", str(tmp_path), "--routes", str(routes)]
    assert routes_table.main(args) == 0
    md = capsys.readouterr().out
    assert "| 1 | AAA-CCC | Aaa - Ccc | 2000 | 3 | 0 | 2 | 2.33 | severe | 2 |" in md
    assert "|  | CCC-DDD | Ccc - Ddd | 9000 | 0 | 3 | 0 |  |  |  |  |  | bumpy + busy |" in md
    assert "A forecast, not what flights measured." in md

    assert routes_table.main(args + ["--format", "csv", "--out", str(tmp_path / "t.csv")]) == 0
    table = list(csv.DictReader(io.StringIO((tmp_path / "t.csv").read_text())))
    assert [r["route"] for r in table] == ["AAA-CCC", "AAA-BBB", "CCC-DDD"] and table[2]["mean_level"] == ""

    assert routes_table.main(args + ["--format", "json"]) == 0
    out = json.loads(capsys.readouterr().out)
    assert out["from"] == "2026-12-15" and out["routes"][2]["mean_level"] is None

    assert routes_table.main(["--from", "2027-02-01", "--to", "2027-02-02", "--log", str(tmp_path),
                              "--routes", str(routes)]) == 1


def test_reads_a_file_the_job_wrote():
    """The first file the workflow committed (2026-11-30), with the real route list."""
    log = FIXTURES / "routes_log"
    meta, rows = routes_table.read_log(log / "2026-12-01" / "dep0000_gen20261130T232507Z.csv.gz")
    assert meta["generated"] == "2026-11-30T23:25:07Z" and meta["wafs_run"] == "2026113018"
    assert list(rows[0]) == HEADER.split(",")
    routes = json.load(open(ROOT / "routes" / "routes.json"))
    # The list only grows: every route of the first file is still in it.
    assert len(rows) == meta["routes"] == 154 and {r["route"] for r in rows} <= {r["id"] for r in routes["routes"]}
    jfk = next(r for r in rows if r["route"] == "JFK-LHR")
    assert (jfk["from"], jfk["min"], jfk["headline"], jfk["calm"], jfk["light"], jfk["moderate"]) == \
        ("JFK", "430", "2", "568", "261", "171")
    newest, _ = routes_table.load(log, date(2026, 12, 1), date(2026, 12, 1))
    table = routes_table.table(newest, routes)
    assert len(table) == len(routes["routes"]) and table[0]["rank"] == 1
    assert table[0]["mean_level"] >= table[1]["mean_level"]
    # The routes added on 2026-11-30 from a turbulence ranking have no row in this file: listed, not ranked.
    added = [r for r in table if r["lists"] == "turbli-2025"]
    assert len(added) == 17 and all(r["rank"] is None and r["samples"] == 0 for r in added)
    busy = routes_table.table(newest, routes, without=["turbli-2025"])
    assert len(busy) == 154 and all("turbli" not in r["lists"] for r in busy)


def test_every_committed_log_file_is_readable():
    routes = {r["id"] for r in json.load(open(ROOT / "routes" / "routes.json"))["routes"]}
    for path in sorted((ROOT / "routes" / "log").glob("*/*.csv.gz")):
        meta, rows = routes_table.read_log(path)
        assert path.parent.name == meta["dep"][:10], path
        assert list(rows[0]) == HEADER.split(","), path
        assert {r["route"] for r in rows} <= routes, path
        for r in rows:
            assert r["dep"] == meta["dep"], path
            shares = sum(int(r[k]) for k in ("calm", "light", "moderate", "strong", "severe", "nodata"))
            assert abs(shares - 1000) <= 3, (path, r)
            assert (r["headline"] == "") == (int(r["nodata"]) == 1000), (path, r)
