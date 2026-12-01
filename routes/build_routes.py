"""Builds routes.json: the fixed list of busy routes the route log follows.

usage: python routes/build_routes.py --airports path/to/airports.json [--out routes/routes.json]

Run on 2026-11-30. Kept so the list can be checked or rebuilt. The log
only makes sense if the list stays the same, so add routes if you must, but
do not remove any. Sources and rules are in ROUTES.md.

airports.json is the Jetcalm app's airport table (OurAirports); a route is
kept only if both airports are in it.
"""
import argparse
import csv
import io
import json
import math
import re
import sys
from datetime import date

import requests

UA = {"User-Agent": "jetcalm-data/1.0 (+https://github.com/JuicyPasta/jetcalm-data)"}
EARTH_KM = 6371.0088
LONG_HAUL_KM = 4000

WIKI_REV = 1386771542
WIKI_API = ("https://en.wikipedia.org/w/api.php?action=query&prop=revisions&rvprop=ids%7Ctimestamp%7Ccontent"
            f"&rvslots=main&format=json&revids={WIKI_REV}")
DOT_DOMESTIC = ("https://data.transportation.gov/resource/tfrh-tu9e.json?$select=airport_1,airport_2,passengers"
                "&$where=year=2025%20AND%20quarter=4&$order=passengers%20DESC&$limit=200")
DOT_INTERNATIONAL = ("https://data.transportation.gov/resource/xgub-n9bw.json?$select=usg_apt,fg_apt,sum(total)%20as%20pax"
                     "&$where=year=2025&$group=usg_apt,fg_apt&$order=pax%20DESC&$limit=600")
CAA_CSV = "https://www.caa.co.uk/Documents/Download/24007/87fb7670-4e10-4aeb-942d-509238aa25a1/17509"

SOURCES = {
    "oag-2025": {
        "title": "OAG, Busiest Flight Routes in the World 2025",
        "url": "https://www.oag.com/busiest-routes-world-2025",
        "measure": "scheduled seats, both directions, January to December 2025",
        "via": f"Wikipedia, List of busiest passenger flight routes, revision {WIKI_REV} (2026-11-20), "
               "rows with a 2025 figure; Vancouver to Toronto and Honolulu to Kahului from the OAG page itself",
        "take": "the 10 busiest routes, the 10 busiest international routes, and 7 more routes OAG names",
    },
    "eurostat-2024": {
        "title": "Eurostat, air passenger transport between main airports (avia_par tables)",
        "url": "https://ec.europa.eu/eurostat/web/transport/database",
        "measure": "passengers carried, 2024, routes reported by the EU, Switzerland and Turkey",
        "via": f"Wikipedia, List of busiest passenger flight routes, revision {WIKI_REV} (2026-11-20), "
               "table 'Europe by passengers carried'",
        "take": "the first 40 routes",
    },
    "caa-2025": {
        "title": "UK Civil Aviation Authority, Annual airport data 2025, Table 12.1 International Air Passenger Route Analysis",
        "url": "https://www.caa.co.uk/data-and-analysis/uk-aviation-market/airports/uk-airport-data/uk-airport-data-2025/annual-2025/",
        "measure": "passengers, 2025, between a UK airport and a foreign airport",
        "take": "the first 30 routes",
    },
    "dot-domestic-2025q4": {
        "title": "US Department of Transportation, Consumer Airfare Report, Table 1a (all US airport pair markets)",
        "url": "https://data.transportation.gov/d/tfrh-tu9e",
        "measure": "passengers per day, October to December 2025 (the quarter with Thanksgiving and Christmas), "
                   "contiguous United States",
        "take": "the first 35 airport pairs",
    },
    "dot-international-2025": {
        "title": "US Department of Transportation, U.S. International Air Passenger and Freight Statistics (T-100 International)",
        "url": "https://data.transportation.gov/d/xgub-n9bw",
        "measure": "passengers, 2025, between a US airport and a foreign airport",
        "take": f"the first 35 airport pairs at least {LONG_HAUL_KM} km apart",
    },
    "turbli-2025": {
        "title": "Turbli, The Most Turbulent Flight Routes of 2025",
        "url": "https://turbli.com/historical-data/most-turbulent-flight-routes-of-2025/",
        "measure": "average turbulence along recorded flight tracks in 2025, from Turbli's forecast archive, "
                   "on its 0 to 100 EDR scale; about 10,000 routes between the 550 largest airports",
        "via": "read on 2026-11-30",
        "take": "the 10 routes of the world list and the first two of each continent list",
        "kind": "turbulence ranking, not a traffic list: these routes are here because readers expect them, "
                "not because they are busy",
    },
}

# OAG 2025 seats (both directions). Top 10 overall, then other routes with a
# 2025 figure in the same table, then the top 10 international.
OAG = [
    ("CJU", "GMP", 14384766, "top 1"), ("CTS", "HND", 12099499, "top 2"), ("FUK", "HND", 11496706, "top 3"),
    ("HAN", "SGN", 11078775, "top 4"), ("JED", "RUH", 9819558, "top 5"), ("MEL", "SYD", 8951497, "top 6"),
    ("HND", "OKA", 8052864, "top 7"), ("BOM", "DEL", 7642016, "top 8"), ("PEK", "SHA", 7454950, "top 9"),
    ("SHA", "SZX", 7138673, "top 10"),
    ("CAN", "SHA", 6354894, ""), ("BOG", "MDE", 6219202, ""), ("PEK", "SZX", 5593766, ""),
    ("CPT", "JNB", 5475986, ""), ("CTU", "PEK", 4605879, ""), ("YVR", "YYZ", 3655423, ""), ("HNL", "OGG", 3000000, ""),
    ("HKG", "TPE", 6832683, "international 1"), ("CAI", "JED", 5753491, "international 2"),
    ("KUL", "SIN", 5574409, "international 3"), ("ICN", "NRT", 5069779, "international 4"),
    ("ICN", "KIX", 4959596, "international 5"), ("CGK", "SIN", 4619323, "international 6"),
    ("DXB", "RUH", 4465632, "international 7"), ("BKK", "HKG", 4169125, "international 8"),
    ("NRT", "TPE", 4021181, "international 9"), ("JFK", "LHR", 3971000, "international 10"),
]

# Turbli 2025: the world list, then the first two of each continent list that
# are not already above. Value: Turbli's average turbulence (EDR, 0 to 100).
TURBLI = [
    ("MDZ", "SCL", 22.983, "world 1, South America 1"), ("XNN", "INC", 18.935, "world 2, Asia 1"),
    ("TFU", "XNN", 18.758, "world 3, Asia 2"), ("COR", "SCL", 18.643, "world 4, South America 2"),
    ("VVI", "SCL", 18.33, "world 5"), ("TFU", "LHW", 18.322, "world 6"), ("MDZ", "SLA", 18.307, "world 7"),
    ("CTU", "INC", 18.282, "world 8"), ("XNN", "LXA", 18.181, "world 9"),
    ("DEN", "JAC", 18.18, "world 10, North America 1"), ("ABQ", "DEN", 18.18, "North America 2"),
    ("GVA", "NCE", 15.367, "Europe 1"), ("MRS", "NCE", 14.89, "Europe 2"),
    ("CHC", "WLG", 15.092, "Oceania 1"), ("BNE", "SYD", 14.992, "Oceania 2"),
    ("DUR", "JNB", 14.707, "Africa 1"), ("CPT", "DUR", 14.647, "Africa 2"),
]

# Wikipedia article title -> IATA, for the Europe table.
WIKI_AIRPORTS = {
    "Josep Tarradellas Barcelona–El Prat Airport": "BCN", "Palma de Mallorca Airport": "PMI",
    "Adolfo Suárez Madrid–Barajas Airport": "MAD", "Istanbul Airport": "IST",
    "Imam Khomeini International Airport": "IKA", "Leonardo da Vinci–Fiumicino Airport": "FCO",
    "Gran Canaria Airport": "LPA", "Catania–Fontanarossa Airport": "CTA", "Lisbon Airport": "LIS",
    "Dublin Airport": "DUB", "Heathrow Airport": "LHR", "İzmir Adnan Menderes Airport": "ADB",
    "Charles de Gaulle Airport": "CDG", "John F. Kennedy International Airport": "JFK",
    "Oslo Airport, Gardermoen": "OSL", "Trondheim Airport, Værnes": "TRD", "Nice Côte d'Azur Airport": "NCE",
    "Bergen Airport, Flesland": "BGO", "Stavanger Airport, Sola": "SVG",
    "Tenerife North–Ciudad de La Laguna Airport": "TFN", "Antalya Airport": "AYT",
    "Athens International Airport": "ATH", "Thessaloniki Airport": "SKG", "Falcone Borsellino Airport": "PMO",
    "Orly Airport": "ORY", "Amsterdam Airport Schiphol": "AMS", "Vnukovo International Airport": "VKO",
    "Sabiha Gökçen International Airport": "SAW", "Ercan International Airport": "ECN",
    "El Dorado International Airport": "BOG", "Ankara Esenboğa Airport": "ESB",
    "Heraklion International Airport": "HER", "Dubai International Airport": "DXB", "Frankfurt Airport": "FRA",
    "Madeira Airport": "FNC", "Düsseldorf Airport": "DUS", "Santorini (Thira) International Airport": "JTR",
    "Sheremetyevo International Airport": "SVO", "Larnaca International Airport": "LCA",
    "Montréal–Trudeau International Airport": "YUL", "Copenhagen Airport": "CPH", "Gatwick Airport": "LGW",
    "Munich Airport": "MUC", "Hamburg Airport": "HAM", "Stockholm Arlanda Airport": "ARN",
    "Milan Malpensa Airport": "MXP", "Toulouse–Blagnac Airport": "TLS", "Ibiza Airport": "IBZ",
    "Mexico City International Airport": "MEX",
}

# CAA airport names -> IATA.
CAA_AIRPORTS = {
    "HEATHROW": "LHR", "GATWICK": "LGW", "MANCHESTER": "MAN", "STANSTED": "STN", "BIRMINGHAM": "BHX",
    "EDINBURGH": "EDI", "NEW YORK (JF KENNEDY)": "JFK", "DUBAI": "DXB", "DOHA HAMAD": "DOH", "DUBLIN": "DUB",
    "DELHI": "DEL", "MADRID": "MAD", "AMSTERDAM": "AMS", "LOS ANGELES INTERNATIONAL": "LAX", "SINGAPORE": "SIN",
    "FRANKFURT MAIN": "FRA", "MUNICH": "MUC", "ISTANBUL": "IST", "MUMBAI": "BOM", "MALAGA": "AGP",
    "BARCELONA": "BCN", "TORONTO": "YYZ", "HONG KONG (CHEK LAP KOK)": "HKG", "PARIS (CHARLES DE GAULLE)": "CDG",
    "ABU DHABI INTERNATIONAL": "AUH", "ZURICH": "ZRH", "LISBON": "LIS", "BOSTON": "BOS",
    "CHICAGO (O'HARE)": "ORD", "MIAMI INTERNATIONAL": "MIA", "GENEVA": "GVA", "SAN FRANCISCO": "SFO",
    "ISTANBUL (SABIHA GOKCEN)": "SAW", "NEW YORK (NEWARK)": "EWR", "COPENHAGEN": "CPH",
    "TENERIFE (SURREINA SOFIA)": "TFS", "ALICANTE": "ALC", "ATHENS": "ATH",
}


# City names for the table where the airport table has the municipality.
CITIES = {"ATH": "Athens", "ADB": "Izmir", "KUL": "Kuala Lumpur", "ECN": "Nicosia (Ercan)", "CJU": "Jeju",
          "LPA": "Gran Canaria", "JTR": "Santorini", "DEL": "Delhi", "MDE": "Medellin",
          "XNN": "Xining", "LXA": "Lhasa", "MRS": "Marseille", "JAC": "Jackson Hole"}


def get(url):
    r = requests.get(url, headers=UA, timeout=60)
    r.raise_for_status()
    return r


def km(a, b):
    p1, l1, p2, l2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin((l2 - l1) / 2) ** 2
    return 2 * math.asin(min(1, math.sqrt(h))) * EARTH_KM


def europe_rows():
    """(rank, airport1, airport2, passengers 2024) from the pinned Wikipedia revision."""
    page = next(iter(get(WIKI_API).json()["query"]["pages"].values()))
    text = page["revisions"][0]["slots"]["main"]["*"]
    section = text.split("===Europe by passengers carried===")[1].split("==National statistics==")[0]
    out = []
    for row in section.split("\n|-")[1:]:
        rank = re.match(r"\s*\|\s*(\d+)\s*(\|\||\n)", row)
        links = [m.group(1) for m in re.finditer(r"\[\[([^\]|]+)(?:\|[^\]]*)?\]\]", row)]
        nums = re.findall(r"(?<![\d,])\d{1,3}(?:,\d{3})+", row)
        if rank and len(links) >= 2 and nums:
            out.append((int(rank.group(1)), links[0], links[1], int(nums[0].replace(",", ""))))
    return out


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--airports", required=True)
    ap.add_argument("--out", default="routes/routes.json")
    a = ap.parse_args(argv)
    table = {r[0]: r for r in json.load(open(a.airports))["airports"]}
    picked, skipped = {}, []

    def add(x, y, source, rank, value):
        if x not in table or y not in table:
            skipped.append(f"{x}-{y} ({source} {rank}): airport not in the app's table")
            return False
        key = "-".join(sorted((x, y)))
        picked.setdefault(key, []).append({"source": source, "rank": rank, "value": value})
        return True

    for x, y, seats, rank in OAG:
        add(x, y, "oag-2025", rank, seats)

    n = 0
    for rank, x, y, pax in europe_rows():
        if n == 40:
            break
        if x not in WIKI_AIRPORTS or y not in WIKI_AIRPORTS:
            sys.exit(f"no IATA code for {x} / {y}")
        n += add(WIKI_AIRPORTS[x], WIKI_AIRPORTS[y], "eurostat-2024", str(rank), pax)

    rows = list(csv.DictReader(io.StringIO(get(CAA_CSV).content.decode("utf-8-sig"))))
    assert rows[0]["report_period"] == "2025", rows[0]
    rows.sort(key=lambda r: -int(r["ty_t_pax"]))
    for i, r in enumerate(rows[:30]):
        add(CAA_AIRPORTS[r["uk_apt"].strip()], CAA_AIRPORTS[r["foreign_apt"].strip()], "caa-2025", str(i + 1),
            int(r["ty_t_pax"]))

    n = 0
    for i, r in enumerate(get(DOT_DOMESTIC).json()):
        if n == 35:
            break
        n += add(r["airport_1"], r["airport_2"], "dot-domestic-2025q4", str(i + 1), round(float(r["passengers"])))

    n = rank = 0
    for r in get(DOT_INTERNATIONAL).json():
        if n == 35:
            break
        x, y = r["usg_apt"], r["fg_apt"]
        if x in table and y in table and km(table[x][5:7], table[y][5:7]) < LONG_HAUL_KM:
            continue
        rank += 1
        n += add(x, y, "dot-international-2025", str(rank), int(float(r["pax"])))

    for x, y, edr, rank in TURBLI:
        add(x, y, "turbli-2025", rank, edr)

    routes, used = [], set()
    for key in sorted(picked):
        x, y = key.split("-")
        d = km(table[x][5:7], table[y][5:7])
        routes.append({"id": key, "from": x, "to": y, "km": round(d),
                       "haul": "long" if d >= LONG_HAUL_KM else "medium" if d >= 1500 else "short",
                       "lists": picked[key]})
        used |= {x, y}
    out = {
        "built": date.today().isoformat(),
        "note": "Fixed list for the route log (ROUTES.md). A route is flown from 'from' to 'to'. Do not remove routes.",
        "airports_from": json.load(open(a.airports)).get("source", ""),
        "sources": SOURCES,
        "airports": {c: {"name": table[c][2], "city": CITIES.get(c, table[c][3]), "country": table[c][4],
                         "lat": table[c][5], "lon": table[c][6]} for c in sorted(used)},
        "routes": routes,
    }
    lines = ["{"]
    for k in ("built", "note", "airports_from"):
        lines.append(f" {json.dumps(k)}: {json.dumps(out[k], ensure_ascii=False)},")
    lines.append(' "sources": ' + json.dumps(SOURCES, ensure_ascii=False, indent=1).replace("\n", "\n ") + ",")
    lines.append(' "airports": {')
    lines.append(",\n".join(f"  {json.dumps(c)}: {json.dumps(v, ensure_ascii=False)}" for c, v in out["airports"].items()))
    lines.append(" },")
    lines.append(' "routes": [')
    lines.append(",\n".join("  " + json.dumps(r, ensure_ascii=False) for r in routes))
    lines.append(" ]")
    lines.append("}")
    open(a.out, "w").write("\n".join(lines) + "\n")
    json.load(open(a.out))
    hauls = {h: sum(r["haul"] == h for r in routes) for h in ("short", "medium", "long")}
    print(f"{len(routes)} routes, {len(used)} airports, {hauls}")
    for s in skipped:
        print("skipped:", s)


if __name__ == "__main__":
    main()
