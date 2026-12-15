"""Build Canadian map/reference assets from official, externally cached sources.

Usage: python scripts/maps/build-canada-geography.py --source-dir <external cache>
       python scripts/maps/build-canada-geography.py --from-existing-ca <campaign map>
Candidate identities never enter the generated assets. Requires only Python's stdlib.
"""
import argparse
import csv
import hashlib
import io
import json
from pathlib import Path
import struct
import zipfile

PROVINCES = {"10": "NL", "11": "PE", "12": "NS", "13": "NB", "24": "QC",
             "35": "ON", "46": "MB", "47": "SK", "48": "AB", "59": "BC",
             "60": "YT", "61": "NT", "62": "NU"}
PARTIES = {"LIB": "Liberal/Libéral", "CON": "Conservative/Conservateur",
           "NDP": "Party/NPD-Nouveau Parti démocratique", "BQ": "Bloc Québécois/Bloc Québécois",
           "GRN": "Green Party/Parti Vert"}
SOURCES = {
    "provinces-cartographic-planar.json": "https://geo.statcan.gc.ca/geo_wa/rest/services/2021/Cartographic_boundary_files/MapServer/0/query?where=1%3D1&outFields=PRUID%2CPRNAME%2CPRENAME&outSR=3347&f=geojson&maxAllowableOffset=500&geometryPrecision=1&returnGeometry=true",
    "cd-planar.json": "https://geo.statcan.gc.ca/geo_wa/rest/services/2021/Digital_boundary_files/MapServer/4/query?where=1%3D1&outFields=CDUID%2CDGUID%2CCDNAME%2CCDTYPE%2CPRUID&outSR=3347&f=geojson&maxAllowableOffset=500&geometryPrecision=1&returnGeometry=true",
    "population-zip.zip": "https://www150.statcan.gc.ca/n1/tbl/csv/98100002-eng.zip",
    "fed-boundaries.zip": "https://www.elections.ca/res/cir/mapsCorner/vector/FederalElectoralDistricts_2025_SHP.zip",
    "votes-table11.csv": "https://www.elections.ca/res/rep/off/ovrGE45/62/data_donnees/table_tableau11.csv",
    "votes-table12.csv": "https://www.elections.ca/res/rep/off/ovrGE45/62/data_donnees/table_tableau12.csv",
}
COORDINATE_SCALE = 100
OVERVIEW_TOLERANCE = 0.48
OVERVIEW_MIN_RING_AREA = 0.04


def label(value):
    return value.replace("\u2014", "-").replace("\u2013", "-")


def dbf_rows(data):
    count, start, size = struct.unpack_from("<IHH", data, 4)
    fields, offset = [], 32
    while data[offset] != 13:
        fields.append((data[offset:offset + 11].split(b"\0")[0].decode(), data[offset + 16]))
        offset += 32
    for i in range(count):
        row, offset = {}, start + i * size + 1
        if data[offset - 1] == 42:
            raise ValueError("Deleted riding record")
        for key, length in fields:
            row[key] = data[offset:offset + length].decode("utf-8").strip()
            offset += length
        yield row


def shp_polygons(data):
    offset = 100
    while offset < len(data):
        _, words = struct.unpack_from(">II", data, offset)
        start = offset + 8
        shape = struct.unpack_from("<I", data, start)[0]
        if shape not in (5, 15):
            raise ValueError(f"Expected polygon, found shape {shape}")
        parts, points = struct.unpack_from("<II", data, start + 36)
        indices = list(struct.unpack_from(f"<{parts}I", data, start + 44)) + [points]
        coords = [struct.unpack_from("<dd", data, start + 44 + parts * 4 + i * 16)
                  for i in range(points)]
        yield [coords[indices[i]:indices[i + 1]] for i in range(parts)]
        offset = start + words * 2


def simplify(points, tolerance=500):
    """Deterministic Douglas-Peucker, retaining small closed rings intact."""
    if len(points) <= 4:
        return points
    a, b = points[0], points[-1]
    dx, dy = b[0] - a[0], b[1] - a[1]
    denominator = dx * dx + dy * dy
    maximum, index = 0, 0
    for i, p in enumerate(points[1:-1], 1):
        t = max(0, min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / denominator)) if denominator else 0
        distance = (p[0] - a[0] - t * dx) ** 2 + (p[1] - a[1] - t * dy) ** 2
        if distance > maximum:
            maximum, index = distance, i
    if maximum <= tolerance * tolerance:
        return [a, b]
    return simplify(points[:index + 1], tolerance)[:-1] + simplify(points[index:], tolerance)


def signed_ring_area(points):
    x0, y0 = points[0]
    return sum((x - x0) * (next_y - y0) - (next_x - x0) * (y - y0)
               for (x, y), (next_x, next_y) in zip(points, points[1:])) / 2


def segment_intersection(a, b, c, d):
    def cross(p, q, r):
        return (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])

    left, right = cross(a, b, c), cross(a, b, d)
    if left * right > 0 or cross(c, d, a) * cross(c, d, b) > 0:
        return None
    if left != right:
        t = left / (left - right)
        return tuple(round(start + t * (end - start)) for start, end in zip(c, d))
    for point in (a, b, c, d):
        if all(min(p[i], q[i]) <= point[i] <= max(p[i], q[i])
               for p, q in ((a, b), (c, d)) for i in (0, 1)):
            return point
    return None


def ring_crossing(points):
    segments = sorted(
        (min(a[0], b[0]), max(a[0], b[0]), min(a[1], b[1]), max(a[1], b[1]), i, a, b)
        for i, (a, b) in enumerate(zip(points, points[1:]))
    )
    active = []
    for segment in segments:
        left, _, bottom, top, i, a, b = segment
        active = [other for other in active if other[1] >= left]
        for _, _, low, high, j, c, d in active:
            if low <= top and high >= bottom and abs(i - j) not in (1, len(points) - 2):
                crossing = segment_intersection(a, b, c, d)
                if crossing is not None:
                    return min(i, j), max(i, j), crossing
        active.append(segment)
    return None


def simple_rings(points):
    pending = [points]
    while pending:
        points = pending.pop()
        points = [p for i, p in enumerate(points) if i == 0 or p != points[i - 1]]
        if len(points) < 4:
            continue
        crossing = ring_crossing(points)
        if crossing is None:
            yield points
        else:
            i, j, point = crossing
            # Separate crossing lobes so the SVG can fill each with the even-odd rule.
            pending.append([point, *points[j + 1:-1], *points[:i + 1], point])
            pending.append([point, *points[i + 1:j + 1], point])


def overview_path(path, bounds):
    bounds = [round(n * COORDINATE_SCALE) for n in bounds]
    tolerance = min(OVERVIEW_TOLERANCE * COORDINATE_SCALE,
                    (bounds[2] - bounds[0]) / 80, (bounds[3] - bounds[1]) / 80)
    min_area = OVERVIEW_MIN_RING_AREA * COORDINATE_SCALE ** 2

    def visible(points, area):
        return area != 0 and (abs(area) >= min_area or any(
            x in (bounds[0], bounds[2]) or y in (bounds[1], bounds[3]) for x, y in points
        ))

    commands = []
    for subpath in path.split("Z"):
        if not subpath:
            continue
        points = []
        for pair in subpath.removeprefix("M").split("L"):
            point = tuple(round(float(n) * COORDINATE_SCALE) for n in pair.split(","))
            if not points or point != points[-1]:
                points.append(point)
        if points[0] != points[-1]:
            points.append(points[0])
        area = signed_ring_area(points)
        if not visible(points, area):
            continue

        # Keep the extrema as anchors when simplifying a closed coastline.
        anchors = {0, len(points) - 1}
        for axis in (0, 1):
            anchors.add(min(range(len(points)), key=lambda i: points[i][axis]))
            anchors.add(max(range(len(points)), key=lambda i: points[i][axis]))
        indices = sorted(anchors)
        simple = [point for a, b in zip(indices, indices[1:])
                  for point in simplify(points[a:b + 1], tolerance)[:-1]]
        simple.append(points[-1])
        if len(set(simple)) < 3 or signed_ring_area(simple) * area <= 0:
            simple = points
        for ring in simple_rings(simple):
            if visible(ring, signed_ring_area(ring)):
                commands.append("M" + "L".join(
                    ",".join(f"{n / COORDINATE_SCALE:.2f}".rstrip("0").rstrip(".") for n in point)
                    for point in ring[:-1]
                ) + "Z")
    if not commands:
        raise ValueError("Province has no visible outline")
    return "".join(commands)


def write_map_json(destination, data):
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n",
                           encoding="utf-8", newline="\n")


def write_campaign_assets(destination, overview, shards):
    for region_id, region in overview["regions"].items():
        shard = shards[region_id]
        # Both sets of paths use the national projection, including the detailed clip.
        region["d"] = overview_path(shard["d"], region["bb"])
        region["shard"] = f"{destination.stem}/{region_id}.json"
        write_map_json(destination.parent / region["shard"], shard)
    write_map_json(destination, overview)


def rebuild_campaign_map(source, destination):
    overview = json.loads(source.read_text(encoding="utf-8"))
    layers = overview["unitLayers"]
    if "shard" in next(iter(overview["regions"].values())):
        shards = {
            region_id: json.loads((source.parent / region["shard"]).read_text(encoding="utf-8"))
            for region_id, region in overview["regions"].items()
        }
    else:
        units = {name: layer.pop("units") for name, layer in layers.items()}
        shards = {
            region_id: {"d": region["d"], "unitsByLayer": {
                name: by_region[region_id] for name, by_region in units.items()
            }}
            for region_id, region in overview["regions"].items()
        }
    write_campaign_assets(destination, overview, shards)


def write_region(destination, units, notice):
    points = [p for unit in units for ring in unit["rings"] for p in ring]
    x0, x1 = min(p[0] for p in points), max(p[0] for p in points)
    y0, y1 = min(p[1] for p in points), max(p[1] for p in points)
    scale = 980 / max(x1 - x0, y1 - y0)
    output = []
    for unit in sorted(units, key=lambda u: u["id"]):
        rings = unit.pop("rings")
        commands = []
        for ring in rings:
            simple = simplify(ring)
            if len(simple) < 4:
                simple = ring
            commands.append("M" + "L".join(f"{10 + (x-x0)*scale:.2f},{10 + (y1-y)*scale:.2f}" for x, y in simple) + "Z")
        output.append({**unit, "path": "".join(commands)})
    result = {"viewBox": f"0 0 {(x1-x0)*scale+20:.2f} {(y1-y0)*scale+20:.2f}",
              "countryId": "CA", "supportedPresets": ["2027-default"], "notice": notice,
              "subdivisions": output}
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_text(json.dumps(result, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8", newline="\n")


def write_campaign_map(destination, source, divisions, ridings):
    provinces = json.loads((source / "provinces-cartographic-planar.json").read_text(encoding="utf-8"))["features"]
    if {f["properties"]["PRUID"] for f in provinces} != set(PROVINCES) or len(provinces) != 13:
        raise ValueError("Incomplete official province geometry")

    def rings(feature):
        geometry = feature["geometry"]
        if geometry["type"] == "Polygon":
            return geometry["coordinates"]
        if geometry["type"] == "MultiPolygon":
            return [r for polygon in geometry["coordinates"] for r in polygon]
        raise ValueError("Expected provincial polygon geometry")

    points = [p for province in provinces for ring in rings(province) for p in ring]
    x0, x1 = min(p[0] for p in points), max(p[0] for p in points)
    y0, y1 = min(p[1] for p in points), max(p[1] for p in points)
    scale = 980 / max(x1 - x0, y1 - y0)

    def project(point):
        return 10 + (point[0] - x0) * scale, 10 + (y1 - point[1]) * scale

    def path(rings):
        commands = []
        for ring in rings:
            simple = simplify(ring)
            if len(simple) < 4:
                simple = ring
            commands.append("M" + "L".join(f"{x:.2f},{y:.2f}" for x, y in map(project, simple)) + "Z")
        return "".join(commands)

    regions = {}
    for province in provinces:
        properties = province["properties"]
        region_id = "CA_" + PROVINCES[properties["PRUID"]]
        points = [project(p) for ring in rings(province) for p in ring]
        regions[region_id] = {"n": properties["PRENAME"], "d": path(rings(province)),
            "bb": [round(min(p[0] for p in points), 2), round(min(p[1] for p in points), 2),
                   round(max(p[0] for p in points), 2), round(max(p[1] for p in points), 2)], "nb": []}
    for region_id, region in regions.items():
        a = region["bb"]
        region["nb"] = sorted(other for other, r in regions.items() if other != region_id and
            a[0] - 3 <= r["bb"][2] and r["bb"][0] - 3 <= a[2] and
            a[1] - 3 <= r["bb"][3] and r["bb"][1] - 3 <= a[3])

    def units(rows):
        return [{"id": r["id"], "n": r["name"], "d": path(r["rings"])} for r in sorted(rows, key=lambda r: r["id"])]

    result = {"w": round((x1 - x0) * scale + 20, 2), "h": round((y1 - y0) * scale + 20, 2),
        "regions": dict(sorted(regions.items())), "units": None, "supportedPresets": ["2027-default"],
        "clipUnitsToRegions": True, "labelMin": [34, 22],
        "notice": "Federal riding projections use 2023 boundaries and 2025 votes. Provincial maps use 2021 census divisions with modeled population weights. The 2021 provincial coastlines clip administrative water areas for display.",
        "unitLayerByType": {"caCommons": "federal-ridings", "snap_caCommons": "federal-ridings", "special_caCommons": "federal-ridings",
            "provincialLegislature": "census-divisions", "governor": "census-divisions", "special_governor": "census-divisions",
            "regionalCouncil": "census-divisions"},
        "unitLayers": {
            "federal-ridings": {"unitLabelPlural": "Federal ridings"},
            "census-divisions": {"unitLabelPlural": "Census divisions"}}}
    shards = {}
    for code, province in PROVINCES.items():
        region_id = "CA_" + province
        shards[region_id] = {"d": regions[region_id]["d"], "unitsByLayer": {
            "federal-ridings": units([r for key, r in ridings.items() if key.startswith(code)]),
            "census-divisions": units(divisions[code])}}
    write_campaign_assets(destination, result, shards)


def build(source, output, campaign_output):
    census_zip = zipfile.ZipFile(source / "population-zip.zip")
    census_file = next(n for n in census_zip.namelist() if n.endswith(".csv") and "MetaData" not in n)
    census = list(csv.DictReader(io.TextIOWrapper(census_zip.open(census_file), encoding="utf-8-sig")))
    population_key = next(k for k in census[0] if k.startswith("Population and dwelling counts (13): Population, 2021"))
    populations = {r["DGUID"]: int(r[population_key]) for r in census if r["DGUID"].startswith("2021A0003")}
    cds = json.loads((source / "cd-planar.json").read_text(encoding="utf-8"))["features"]
    if len(populations) != 293 or len(cds) != 293:
        raise ValueError("Incomplete 2021 census-division roster")
    groups = {p: [] for p in PROVINCES}
    for feature in cds:
        p = feature["properties"]
        coords = feature["geometry"]["coordinates"]
        rings = coords if feature["geometry"]["type"] == "Polygon" else [r for polygon in coords for r in polygon]
        population = populations[p["DGUID"]]
        groups[p["PRUID"]].append({"id": f"CA-CD-2021-{p['CDUID']}", "name": label(p["CDNAME"]),
            "divisionType": p["CDTYPE"], "population": population, "electorate": population, "rings": rings})
    summaries = list(csv.DictReader(io.StringIO((source / "votes-table11.csv").read_text(encoding="utf-8-sig"))))
    code_key = next(k for k in summaries[0] if k.startswith("Electoral District Number/"))
    summaries = {r[code_key]: r for r in summaries}
    votes = {code: {} for code in summaries}
    for row in csv.DictReader(io.StringIO((source / "votes-table12.csv").read_text(encoding="utf-8-sig"))):
        code = row[code_key]
        party = next((k for k, suffix in PARTIES.items() if row["Candidate/Candidat"].endswith(suffix)), "OTH")
        votes[code][party] = votes[code].get(party, 0) + int(row["Votes Obtained/Votes obtenus"])
    archive = zipfile.ZipFile(source / "fed-boundaries.zip")
    records = list(dbf_rows(archive.read("SHP/FED_CA_2025_EN.dbf")))
    polygons = list(shp_polygons(archive.read("SHP/FED_CA_2025_EN.shp")))
    if len(records) != len(polygons):
        raise ValueError("Shapefile record mismatch")
    ridings = {}
    for record, rings in zip(records, polygons):
        code = str(int(record["FED_NUM"]))
        if record["REPORDER"] != "2023" or code not in summaries:
            raise ValueError("Unqualified riding boundary vintage")
        summary = summaries[code]
        total = sum(votes[code].values())
        if total != int(summary["Valid Ballots/Bulletins valides"]):
            raise ValueError(f"Riding vote totals disagree: {code}")
        unit = ridings.setdefault(code, {"id": f"CA-FED-2023-{code}", "name": label(record["ED_NAMEE"]),
            "electorate": int(summary["Electors/Électeurs"]), "population": int(summary["Population"]),
            "partyShares": {p: v / total for p, v in sorted(votes[code].items())}, "rings": []})
        unit["rings"].extend(rings)
    if len(ridings) != 343 or sum(populations.values()) != sum(int(r["Population"]) for r in summaries.values()):
        raise ValueError("Incomplete riding roster or census population mismatch")
    write_campaign_map(campaign_output, source, groups, ridings)
    for code, province in PROVINCES.items():
        state = f"CA_{province}"
        write_region(output / "census-divisions" / f"{state}.json", groups[code],
            "Modeled census-division distribution using 2021 population weights scaled to the game's provincial population. No observed local voting baseline is available. Digital boundaries include assigned water areas.")
        write_region(output / "federal-ridings" / f"{state}.json", [r for c, r in ridings.items() if c.startswith(code)],
            "Projected riding placement uses the 2023 boundaries and 2025 federal vote shares. Provincial seat totals follow the game's aggregate allocation. Unmatched parties use province-wide shares. Digital boundaries include assigned water areas.")
    manifest = {"countryId": "CA", "censusYear": 2021, "boundaryOrder": 2023, "electionYear": 2025,
        "projection": "NAD83 / Statistics Canada Lambert (EPSG:3347)", "simplificationMetres": 500,
        "censusDivisions": 293, "federalRidings": 343, "censusPopulation": sum(populations.values()),
        "populationBaseline": "ca-census-2021-proportional", "supportedPresets": ["2027-default"],
        "sources": [{"file": name, "url": url, "sha256": hashlib.sha256((source / name).read_bytes()).hexdigest()} for name, url in SOURCES.items()],
        "licence": ["Statistics Canada Open Licence", "Open Government Licence - Canada"],
        "coverage": {f"CA_{p}": {"censusDivisions": len(groups[c]), "federalRidings": sum(k.startswith(c) for k in ridings)} for c, p in PROVINCES.items()}}
    (output / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8", newline="\n")
    print("Qualified 293 census divisions, 343 ridings and 36,991,981 reference residents")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    inputs = parser.add_mutually_exclusive_group(required=True)
    inputs.add_argument("--source-dir", type=Path)
    inputs.add_argument("--from-existing-ca", type=Path)
    parser.add_argument("--output-dir", type=Path, default=Path("src/data/subdivisions/ca"))
    parser.add_argument("--campaign-output", type=Path, default=Path("public/geo/campaign-manager/ca.json"))
    args = parser.parse_args()
    if args.from_existing_ca:
        rebuild_campaign_map(args.from_existing_ca, args.campaign_output)
    else:
        build(args.source_dir, args.output_dir, args.campaign_output)
