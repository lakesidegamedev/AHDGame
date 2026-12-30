#!/usr/bin/env python3
"""Import population and GDP for every country and starting year.

Sources, in the order they are used. All allow reuse with attribution.
1. IMF World Economic Outlook, only for years that have not happened yet: GDP in
   current US dollars (NGDPD) and population (LP).
2. World Bank World Development Indicators, from 1960: NY.GDP.MKTP.CD and
   SP.POP.TOTL. It replaces official exchange rates that were badly distorted, so
   it comes before the UN series, which mostly keeps them. In 1979 the two differ
   by a factor of four for Nigeria and more than five for Burma.
3. UN National Accounts Main Aggregates, from 1970: GDP and GDP per head in current
   US dollars. It covers what the World Bank leaves out, such as North Korea, the
   Soviet Union and Yugoslavia.

Countries are matched on the UN M49 numeric codes the game already stores as
`mapFeatureIds`, never on names. A country with no source is listed as missing
and keeps the game's estimate. Nothing is interpolated.

Usage:
  npx tsx scripts/seeds/list-world-entities.ts > entities.json
  python3 scripts/seeds/import_world_figures.py entities.json <cache-folder>

Downloads are kept in the cache folder and reused. Delete them to refresh.
Standard library only.
"""
import csv
import json
import pathlib
import sys
import urllib.request
import xml.etree.ElementTree as ElementTree
import zipfile

OUT = pathlib.Path(__file__).resolve().parents[2] / "src/lib/seeds/reference/worldFigures.json"
UN_FILES = "https://unstats.un.org/unsd/amaapi/api/file/"
WORLD_BANK = "https://api.worldbank.org/v2/country/all/indicator/{}?format=json&per_page=20000&date=1960:2026"
FILES = {
    "wb_gdp.json": WORLD_BANK.format("NY.GDP.MKTP.CD"),
    "wb_pop.json": WORLD_BANK.format("SP.POP.TOTL"),
    "un_gdp_usd.xlsx": UN_FILES + "2",
    "un_percap.xlsx": UN_FILES + "9",
    "weo.json": "https://api.imf.org/external/sdmx/3.0/data/dataflow/IMF.RES/WEO/+/*.NGDPD+LP.A?format=csv",
    "country-codes.csv": "https://raw.githubusercontent.com/datasets/country-codes/main/data/country-codes.csv",
}
# States that ended carry their own UN code: entity -> (code, last year it applies).
# The UN closes most of these series a year early, so the last observation stands in.
FORMER = {
    "RU": ("810", 1991), "YU": ("890", 1991), "CS": ("200", 1991), "ET": ("230", 1993),
    "SD": ("736", 2010), "YE": ("886", 1990), "YD": ("720", 1990),
}
# The UN reports mainland Tanzania and Zanzibar separately.
PARTS = {"834": ["835", "836"]}
# The UN series joins the two German states before 1991, so neither one has a figure.
UNSPLIT = {"DE": 1990, "DD": 1990}
OBSERVED_UNTIL = 2025
# How far back the latest observation may be before a country counts as missing.
MAX_AGE = 6
NS = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"


def fetch(folder):
    folder.mkdir(parents=True, exist_ok=True)
    for name, url in FILES.items():
        path = folder / name
        if path.exists():
            continue
        request = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (data import)"})
        with urllib.request.urlopen(request, timeout=60) as response:
            path.write_bytes(response.read())


def rows(path):
    """Every row of the first sheet as {column letters: text}."""
    book = zipfile.ZipFile(path)
    shared = []
    if "xl/sharedStrings.xml" in book.namelist():
        for item in ElementTree.fromstring(book.read("xl/sharedStrings.xml")).findall(NS + "si"):
            shared.append("".join(text.text or "" for text in item.iter(NS + "t")))
    for row in ElementTree.fromstring(book.read("xl/worksheets/sheet1.xml")).iter(NS + "row"):
        cells = {}
        for cell in row.findall(NS + "c"):
            column = "".join(char for char in cell.get("r") if char.isalpha())
            value = cell.find(NS + "v")
            if value is not None:
                cells[column] = shared[int(value.text)] if cell.get("t") == "s" else value.text
            else:
                cells[column] = "".join(text.text or "" for text in cell.iter(NS + "t"))
        yield cells


def table(path, indicator=None):
    """{M49 code: {year: value}} from a UN national accounts sheet."""
    out, header = {}, None
    for cells in rows(path):
        if header is None:
            if cells.get("A") == "CountryID":
                header = {column: int(name) for column, name in cells.items() if name.isdigit()}
            continue
        if indicator and cells.get("C") != indicator:
            continue
        code = (cells.get("A") or "").zfill(3)
        out[code] = {year: float(cells[column]) for column, year in header.items() if cells.get(column)}
    return out


def imf(path, codes):
    """{M49 code: {year: (gdp, population)}} from the World Economic Outlook."""
    data = json.loads(path.read_text())["data"]
    structure = data["structures"][0]["dimensions"]
    countries, indicators = (dimension["values"] for dimension in structure["series"][:2])
    years = [int(value["value"]) for value in structure["observation"][0]["values"]]
    series = {}
    for key, entry in data["dataSets"][0]["series"].items():
        country, indicator = key.split(":")[:2]
        code = codes.get(countries[int(country)]["id"])
        if code:
            series.setdefault(code, {})[indicators[int(indicator)]["id"]] = {
                years[int(index)]: float(value[0])
                for index, value in entry["observations"].items()
                if value and value[0] not in (None, "", "n/a")
            }
    return {
        code: {year: (gdp, found["LP"][year]) for year, gdp in found.get("NGDPD", {}).items() if year in found.get("LP", {})}
        for code, found in series.items()
    }


def world_bank(folder, codes):
    """{M49 code: {year: (GDP, population)}} from World Development Indicators."""
    series = []
    for name in ("wb_gdp.json", "wb_pop.json"):
        found = {}
        for row in json.loads((folder / name).read_text())[1]:
            code = codes.get(row["countryiso3code"])
            if code and row["value"] is not None:
                found[(code, int(row["date"]))] = float(row["value"])
        series.append(found)
    out = {}
    for (code, year), gdp in series[0].items():
        if (code, year) in series[1]:
            out.setdefault(code, {})[year] = (gdp, series[1][(code, year)])
    return out


def total(series, codes, year):
    """(population, GDP) summed over codes, or None when any of them is missing."""
    found = [series.get(code, {}).get(year) for code in codes]
    if not codes or not all(found):
        return None
    return sum(row[1] for row in found), sum(row[0] for row in found)


def figure(entity, year, bank, un, weo):
    """(population, GDP in dollars, year observed, source), or None when no source has it."""
    if year <= UNSPLIT.get(entity["id"], 0):
        return None
    former = FORMER.get(entity["id"])
    codes = entity["mapFeatureIds"]
    if former and year <= former[1]:
        at = min(year, max(un[former[0]]))
        return (*total(un, [former[0]], at), at, "un-nama")
    if year > OBSERVED_UNTIL:
        found = total(weo, codes, year)
        if found:
            return (*found, year, "imf-weo")
    parts = [part for code in codes for part in PARTS.get(code, [code])]
    newest = min(year, OBSERVED_UNTIL)
    for at in range(newest, newest - (MAX_AGE if year > OBSERVED_UNTIL else 1), -1):
        for series, wanted, source in ((bank, codes, "wb-wdi"), (un, parts, "un-nama")):
            found = total(series, wanted, at)
            if found:
                return (*found, at, source)
    found = total(weo, codes, year)
    return (*found, year, "imf-weo") if found else None


def main():
    entities, folder = json.loads(pathlib.Path(sys.argv[1]).read_text()), pathlib.Path(sys.argv[2])
    fetch(folder)
    with (folder / "country-codes.csv").open(encoding="utf-8") as handle:
        codes = {row["ISO3166-1-Alpha-3"]: row["M49"].zfill(3) for row in csv.DictReader(handle) if row["M49"]}
    gdp = table(folder / "un_gdp_usd.xlsx", "Gross Domestic Product (GDP)")
    head = table(folder / "un_percap.xlsx")
    un = {
        code: {year: (value, value / head[code][year]) for year, value in years.items() if head.get(code, {}).get(year)}
        for code, years in gdp.items()
    }
    bank = world_bank(folder, codes)
    weo = imf(folder / "weo.json", codes)
    eras = {}
    for preset, era in entities.items():
        if era["year"] < 1970:
            continue
        found, missing = {}, []
        for entity in era["entities"]:
            row = figure(entity, era["year"], bank, un, weo)
            if row is None:
                missing.append(entity["id"])
                continue
            population, dollars, year, source = row
            # Same order as "columns" below. Rows keep the file small enough for the app build.
            found[entity["id"]] = [round(population), round(dollars / 1e6), year, source]
        eras[preset] = {"countries": found, "missing": missing}
        print(preset, len(found), "found, missing:", ", ".join(missing) or "none")
    OUT.write_text(json.dumps({
        "sources": {
            "imf-weo": "International Monetary Fund, World Economic Outlook database: NGDPD and LP",
            "wb-wdi": "World Bank, World Development Indicators: NY.GDP.MKTP.CD and SP.POP.TOTL (CC BY 4.0)",
            "un-nama": "United Nations Statistics Division, National Accounts Main Aggregates: GDP and GDP per head, current US dollars",
        },
        "columns": ["population", "gdpMillionsUsd", "year", "source"],
        "eras": eras,
    }, indent=1) + "\n")


if __name__ == "__main__":
    main()
