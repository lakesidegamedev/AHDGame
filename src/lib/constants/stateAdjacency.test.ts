import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { STATE_ADJACENCY, adjacentStates } from "./stateAdjacency";
import type { CountryId } from "./countries";
import { UK_MAP_REGISTRY } from "@/lib/countries/uk/geographyFacts";
import { states1953 } from "@/lib/countries/us/data/usStates1953";
import { atRegions } from "@/lib/countries/at/data/atRegions";
import { balRegions } from "@/lib/countries/bal/data/balRegions";
import { bgRegions } from "@/lib/countries/bg/data/bgRegions";
import { blrRegions } from "@/lib/countries/blr/data/blrRegions";
import { brRegions } from "@/lib/countries/br/data/brRegions";
import { cnRegions } from "@/lib/countries/cn/data/cnRegions";
import { csRegions } from "@/lib/countries/cs/data/csRegions";
import { ddRegions } from "@/lib/countries/dd/data/ddRegions";
import { deRegions } from "@/lib/countries/de/data/deRegions";
import { esRegions } from "@/lib/countries/es/data/esRegions";
import { fiRegions } from "@/lib/countries/fi/data/fiRegions";
import { frRegions } from "@/lib/countries/fr/data/frRegions";
import { grRegions } from "@/lib/countries/gr/data/grRegions";
import { huRegions } from "@/lib/countries/hu/data/huRegions";
import { ieRegions } from "@/lib/countries/ie/data/ieRegions";
import { itRegions } from "@/lib/countries/it/data/itRegions";
import { jpRegions } from "@/lib/countries/jp/data/jpRegions";
import { ngRegions } from "@/lib/countries/ng/data/ngRegions";
import { plRegions } from "@/lib/countries/pl/data/plRegions";
import { roRegions } from "@/lib/countries/ro/data/roRegions";
import { ruRegions } from "@/lib/countries/ru/data/ruRegions";
import { scoRegions } from "@/lib/countries/sco/data/scoRegions";
import { seRegions } from "@/lib/countries/se/data/seRegions";
import { trRegions } from "@/lib/countries/tr/data/trRegions";
import { uaRegions } from "@/lib/countries/ukr/data/uaRegions";
import { ukRegions } from "@/lib/countries/uk/data/ukRegions";
import { walRegions } from "@/lib/countries/wal/data/walRegions";
import { caRegions2027 } from "@/lib/countries/ca/data/caRegions2027";
import { qcRegions } from "@/lib/countries/qc/data/qcRegions";
import { abRegions } from "@/lib/countries/ab/data/abRegions";
import { rtxRegions } from "@/lib/countries/rtx/data/rtxRegions";
import { rcaRegions } from "@/lib/countries/rca/data/rcaRegions";
import { nenRegions } from "@/lib/countries/nen/data/nenRegions";
import { yuRegions } from "@/lib/countries/yu/data/yuRegions";
import { inRegions2027 } from "@/lib/countries/in/data/inRegions2027";
import { auRegions2027 } from "@/lib/countries/au/data/auRegions2027";
import { krRegions2027 } from "@/lib/countries/kr/data/krRegions2027";
import { twRegions2027 } from "@/lib/countries/tw/data/twRegions2027";
import { saRegions2027 } from "@/lib/countries/sa/data/saRegions2027";
import { irRegions2027 } from "@/lib/countries/ir/data/irRegions2027";
import { mxRegions2027 } from "@/lib/countries/mx/data/mxRegions2027";
import { zaRegions2027 } from "@/lib/countries/za/data/zaRegions2027";
import { arRegions2027 } from "@/lib/countries/ar/data/arRegions2027";

const COUNTRY_REGIONS: Readonly<Record<CountryId, readonly { _id: string }[]>> = {
  US: states1953,
  UK: ukRegions,
  DE: deRegions,
  JP: jpRegions,
  IE: ieRegions,
  BR: brRegions,
  CN: cnRegions,
  NG: ngRegions,
  HU: huRegions,
  PL: plRegions,
  RO: roRegions,
  YU: yuRegions,
  BG: bgRegions,
  BLR: blrRegions,
  UKR: uaRegions,
  CS: csRegions,
  BAL: balRegions,
  RU: ruRegions,
  FR: frRegions,
  IT: itRegions,
  ES: esRegions,
  SE: seRegions,
  TR: trRegions,
  GR: grRegions,
  AT: atRegions,
  FI: fiRegions,
  DD: ddRegions,
  SCO: scoRegions,
  WAL: walRegions,
  CA: caRegions2027,
  QC: qcRegions,
  AB: abRegions,
  RTX: rtxRegions,
  RCA: rcaRegions,
  NEN: nenRegions,
  IN: inRegions2027,
  AU: auRegions2027,
  KR: krRegions2027,
  TW: twRegions2027,
  SA: saRegions2027,
  IR: irRegions2027,
  MX: mxRegions2027,
  ZA: zaRegions2027,
  AR: arRegions2027,
};

const ALL_COUNTRIES = Object.keys(COUNTRY_REGIONS) as CountryId[];

const DELIBERATE_DISCONNECTED_REGIONS: Partial<Record<CountryId, readonly string[]>> = {
  RU: ["MOL"],
};

interface GeoJsonFeature {
  readonly id?: string | number;
  readonly properties?: Readonly<Record<string, unknown>>;
  readonly geometry?: { readonly coordinates?: unknown };
}

interface GeoJsonFeatureCollection {
  readonly features: readonly GeoJsonFeature[];
}

function edgeKey(a: string, b: string): string {
  return [a, b].sort().join("-");
}

function adjacencyEdges(map: Readonly<Record<string, readonly string[]>>): Set<string> {
  return new Set(
    Object.entries(map).flatMap(([from, neighbors]) => neighbors.map((to) => edgeKey(from, to)))
  );
}

function sharedBoundaryEdges(
  fileName: string,
  regionForFeature: (feature: GeoJsonFeature) => unknown
): Set<string> {
  const collection = JSON.parse(
    readFileSync(`public/${fileName}`, "utf8")
  ) as GeoJsonFeatureCollection;
  const segmentOwners = new Map<string, Set<string>>();

  const visitCoordinates = (value: unknown, region: string): void => {
    if (!Array.isArray(value)) return;
    const first = value[0];
    if (Array.isArray(first) && typeof first[0] === "number") {
      for (let index = 1; index < value.length; index += 1) {
        const previous = JSON.stringify(value[index - 1]);
        const current = JSON.stringify(value[index]);
        if (previous === current) continue;
        const segment = [previous, current].sort().join("|");
        const owners = segmentOwners.get(segment) ?? new Set<string>();
        owners.add(region);
        segmentOwners.set(segment, owners);
      }
      return;
    }
    for (const child of value) visitCoordinates(child, region);
  };

  for (const feature of collection.features) {
    const region = regionForFeature(feature);
    if (typeof region !== "string" || region.length === 0) {
      throw new Error(
        `${fileName}: feature ${String(feature.id ?? feature.properties?.id ?? "<unknown>")} has no region mapping`
      );
    }
    if (!feature.geometry?.coordinates) {
      throw new Error(`${fileName}: region ${region} has no geometry coordinates`);
    }
    visitCoordinates(feature.geometry.coordinates, region);
  }

  const edges = new Set<string>();
  for (const owners of segmentOwners.values()) {
    const regions = [...owners];
    for (let left = 0; left < regions.length; left += 1) {
      for (let right = left + 1; right < regions.length; right += 1) {
        edges.add(edgeKey(regions[left]!, regions[right]!));
      }
    }
  }
  return edges;
}

const NON_SEGMENT_ADJACENCIES = {
  US: [
    edgeKey("AK", "WA"),
    edgeKey("AK", "HI"),
    edgeKey("CA", "HI"),
    edgeKey("OR", "HI"),
    edgeKey("WA", "HI"),
    edgeKey("AZ", "CO"),
    edgeKey("NM", "UT"),
  ],
  UK: [edgeKey("NIR", "NWE"), edgeKey("NIR", "SCO"), edgeKey("NIR", "WAL")],
  JP: [edgeKey("CGK", "KYU"), edgeKey("HOK", "TOH"), edgeKey("KNS", "SHI")],
} as const;

describe("STATE_ADJACENCY", () => {
  describe("symmetry invariant", () => {
    // For every (country, A, B), B ∈ adjacency[A] must imply A ∈ adjacency[B].
    // A broken symmetry would mean the picker offers an inconsistent set
    // of states from different chair home-state perspectives.
    for (const country of ALL_COUNTRIES) {
      it(`is symmetric for ${country}`, () => {
        const map = STATE_ADJACENCY[country];
        const broken: Array<{ from: string; to: string }> = [];
        for (const [from, neighbors] of Object.entries(map)) {
          for (const to of neighbors) {
            const reverse = map[to];
            if (!reverse || !reverse.includes(from)) {
              broken.push({ from, to });
            }
          }
        }
        expect(broken).toEqual([]);
      });
    }
  });

  describe("no self-edges", () => {
    // adjacency[X] must not include X itself — the caller prepends the
    // home state separately so it doesn't appear twice in the picker.
    for (const country of ALL_COUNTRIES) {
      it(`has no self-edges for ${country}`, () => {
        const map = STATE_ADJACENCY[country];
        for (const [from, neighbors] of Object.entries(map)) {
          expect(neighbors).not.toContain(from);
        }
      });
    }
  });

  describe("seed and transferred-region vocabulary", () => {
    // Ireland also supports Ulster after reunification. Runtime callers filter
    // this graph to the regions currently owned by the country.
    const transferredRegions: Partial<Record<CountryId, readonly string[]>> = { IE: ["NIR"] };
    for (const country of ALL_COUNTRIES) {
      it(`covers exactly the seeded and supported transferred IDs for ${country}`, () => {
        const expected = [
          ...COUNTRY_REGIONS[country].map((region) => region._id),
          ...(transferredRegions[country] ?? []),
        ].sort();
        expect(Object.keys(STATE_ADJACENCY[country]).sort()).toEqual(expected);
      });

      it(`references only seeded or supported transferred IDs for ${country}`, () => {
        const seeded = new Set([
          ...COUNTRY_REGIONS[country].map((region) => region._id),
          ...(transferredRegions[country] ?? []),
        ]);
        for (const [from, neighbors] of Object.entries(STATE_ADJACENCY[country])) {
          expect(seeded.has(from), from).toBe(true);
          for (const to of neighbors) {
            expect(seeded.has(to), `${from} -> ${to}`).toBe(true);
          }
        }
      });
    }
  });

  describe("connectivity invariant", () => {
    for (const country of ALL_COUNTRIES) {
      it(`is connected for ${country} apart from documented exceptions`, () => {
        const map = STATE_ADJACENCY[country];
        const disconnected = new Set(DELIBERATE_DISCONNECTED_REGIONS[country] ?? []);
        const connectedIds = Object.keys(map).filter((id) => !disconnected.has(id));
        const start = connectedIds[0]!;
        const seen = new Set<string>([start]);
        const queue = [start];

        while (queue.length > 0) {
          for (const next of map[queue.pop()!] ?? []) {
            if (!disconnected.has(next) && !seen.has(next)) {
              seen.add(next);
              queue.push(next);
            }
          }
        }

        expect([...seen].sort()).toEqual(connectedIds.sort());
        for (const region of disconnected) {
          expect(map[region]).toEqual([]);
        }
      });
    }
  });

  describe("US, UK, and JP geometry parity", () => {
    const geometryCases = [
      {
        country: "US",
        fileName: "usa-regions.json",
        regionForFeature: (feature: GeoJsonFeature) =>
          feature.properties?.regionCode as string | undefined,
      },
      {
        country: "UK",
        fileName: "uk-nuts1.json",
        regionForFeature: (feature: GeoJsonFeature) =>
          UK_MAP_REGISTRY.featureIdToStateId?.[String(feature.id ?? feature.properties?.id ?? "")],
      },
      {
        country: "JP",
        fileName: "japan-regions.json",
        regionForFeature: (feature: GeoJsonFeature) =>
          feature.properties?.regionCode as string | undefined,
      },
    ] as const;

    it.each(geometryCases)(
      "$country matches every shared map boundary plus documented point or transport links",
      ({ country, fileName, regionForFeature }) => {
        const expected = sharedBoundaryEdges(fileName, regionForFeature);
        for (const edge of NON_SEGMENT_ADJACENCIES[country]) expected.add(edge);

        expect([...adjacencyEdges(STATE_ADJACENCY[country])].sort()).toEqual([...expected].sort());
      }
    );
  });

  describe("known US adjacencies", () => {
    it("CA borders AZ, NV, OR and connects to HI by sea", () => {
      expect([...adjacentStates("US", "CA")].sort()).toEqual(["AZ", "HI", "NV", "OR"]);
    });
    it("NY borders CT, MA, NJ, PA, VT", () => {
      expect([...adjacentStates("US", "NY")].sort()).toEqual(["CT", "MA", "NJ", "PA", "VT"]);
    });
    it("TX borders AR, LA, NM, OK", () => {
      expect([...adjacentStates("US", "TX")].sort()).toEqual(["AR", "LA", "NM", "OK"]);
    });
    it("HI connects to exactly AK, CA, OR, WA by Pacific sea links", () => {
      expect([...adjacentStates("US", "HI")].sort()).toEqual(["AK", "CA", "OR", "WA"]);
      for (const state of ["AK", "CA", "OR", "WA"]) {
        expect(adjacentStates("US", state)).toContain("HI");
      }
    });
    it("AK borders WA by sea-border convention", () => {
      expect(adjacentStates("US", "AK")).toContain("WA");
    });
    it("MI borders WI via Lake Michigan", () => {
      expect(adjacentStates("US", "MI")).toContain("WI");
      expect(adjacentStates("US", "WI")).toContain("MI");
    });
  });

  describe("known UK adjacencies", () => {
    it("LON borders SEE and EAE", () => {
      expect([...adjacentStates("UK", "LON")].sort()).toEqual(["EAE", "SEE"]);
    });
    it("NIR borders NWE, SCO, and WAL across the Irish Sea", () => {
      expect([...adjacentStates("UK", "NIR")].sort()).toEqual(["NWE", "SCO", "WAL"]);
    });
    it.each([
      ["NWE", "SCO"],
      ["EMI", "NWE"],
      ["EMI", "SEE"],
      ["SEE", "WMI"],
    ])("%s borders %s by land", (from, to) => {
      expect(adjacentStates("UK", from)).toContain(to);
      expect(adjacentStates("UK", to)).toContain(from);
    });
    it("EAE does not border YHU", () => {
      expect(adjacentStates("UK", "EAE")).not.toContain("YHU");
      expect(adjacentStates("UK", "YHU")).not.toContain("EAE");
    });
    it("WAL and NIR are adjacent across the Irish Sea", () => {
      expect(adjacentStates("UK", "WAL")).toContain("NIR");
      expect(adjacentStates("UK", "NIR")).toContain("WAL");
    });
  });

  describe("known DE adjacencies", () => {
    it("BE (Berlin) is enclaved within BB only", () => {
      expect(adjacentStates("DE", "BE")).toEqual(["BB"]);
    });
    it("BY borders BW, HE, TH, SN", () => {
      expect([...adjacentStates("DE", "BY")].sort()).toEqual(["BW", "HE", "SN", "TH"]);
    });
    it("SL only borders RP", () => {
      expect(adjacentStates("DE", "SL")).toEqual(["RP"]);
    });
  });

  describe("known JP adjacencies", () => {
    it("HOK borders TOH via Tsugaru Strait", () => {
      expect(adjacentStates("JP", "HOK")).toEqual(["TOH"]);
    });
    it("KYU only borders CGK via Kanmon Strait", () => {
      expect(adjacentStates("JP", "KYU")).toEqual(["CGK"]);
    });
    it("TOH borders CHU along the Niigata boundary", () => {
      expect(adjacentStates("JP", "TOH")).toContain("CHU");
      expect(adjacentStates("JP", "CHU")).toContain("TOH");
    });
  });

  describe("known CN adjacencies", () => {
    it("DB (Dongbei) borders HB (Huabei) only", () => {
      expect(adjacentStates("CN", "DB")).toEqual(["HB"]);
    });
    it("HZ (Huazhong) is the most connected macro-region", () => {
      expect([...adjacentStates("CN", "HZ")].sort()).toEqual(["HB", "HD", "HN", "XB", "XN"]);
    });
  });

  describe("known RU adjacencies", () => {
    it("FEA (Far East) only borders ESB (East Siberia)", () => {
      expect(adjacentStates("RU", "FEA")).toEqual(["ESB"]);
    });
    it("MOL (Moldova) is an exclave: its only neighbours left RU", () => {
      // The Moldavian SSR bordered the Ukrainian SSR and Romania only, and
      // Ukraine is its own country now.
      expect(adjacentStates("RU", "MOL")).toEqual([]);
    });
    it("KAZ (Kazakhstan) borders CAS, URA, VOL, WSB", () => {
      expect([...adjacentStates("RU", "KAZ")].sort()).toEqual(["CAS", "URA", "VOL", "WSB"]);
    });
    it("TRA borders CAS via the Baku–Krasnovodsk Caspian ferry", () => {
      expect(adjacentStates("RU", "TRA")).toContain("CAS");
      expect(adjacentStates("RU", "CAS")).toContain("TRA");
    });
    it("has no edges to the republics that became their own countries", () => {
      for (const region of Object.keys(STATE_ADJACENCY.RU)) {
        for (const gone of ["UKR", "BEL", "BLT"]) {
          expect(adjacentStates("RU", region), `${region} -> ${gone}`).not.toContain(gone);
        }
      }
    });
  });

  describe("known DD adjacencies", () => {
    it("BEO (East Berlin) is enclaved within BB only", () => {
      expect(adjacentStates("DD", "BEO")).toEqual(["BB"]);
    });
    it("TH borders SN and ST", () => {
      expect([...adjacentStates("DD", "TH")].sort()).toEqual(["SN", "ST"]);
    });
    it("MV only borders BB (SH/NI neighbors are West German)", () => {
      expect(adjacentStates("DD", "MV")).toEqual(["BB"]);
    });
    it("matches the DE map restricted to the shared eastern-Länder codes", () => {
      // DD reuses the modern eastern-Länder codes (see ddRegions.ts), so for
      // every pair of shared codes, the two maps must agree on whether they
      // border. BEO is DD-exclusive and excluded from the comparison.
      const shared = ["BB", "MV", "SN", "ST", "TH"];
      for (const a of shared) {
        for (const b of shared) {
          if (a === b) continue;
          expect(adjacentStates("DD", a).includes(b)).toBe(adjacentStates("DE", a).includes(b));
        }
      }
    });
  });

  describe("RU coverage", () => {
    it("includes exactly the 14 ruRegions seed IDs", () => {
      const expected = ruRegions.map((r) => r._id);
      expect(Object.keys(STATE_ADJACENCY.RU).sort()).toEqual([...expected].sort());
    });
    it("is fully connected apart from the documented MOL exclave", () => {
      // MOL lost its only neighbour when Ukraine became its own country, so the
      // RU graph is one connected body plus Moldova. Any OTHER stranded region
      // is a data error.
      const { MOL: _mol, ...map }: Record<string, readonly string[]> = STATE_ADJACENCY.RU;
      const start = Object.keys(map)[0]!;
      const seen = new Set<string>([start]);
      const queue = [start];
      while (queue.length > 0) {
        for (const next of map[queue.pop()!] ?? []) {
          if (!seen.has(next)) {
            seen.add(next);
            queue.push(next);
          }
        }
      }
      expect([...seen].sort()).toEqual(Object.keys(map).sort());
    });
  });

  describe("DD coverage", () => {
    it("includes exactly the 6 ddRegions seed IDs", () => {
      const expected = ddRegions.map((r) => r._id);
      expect(Object.keys(STATE_ADJACENCY.DD).sort()).toEqual([...expected].sort());
    });
    it("is fully connected (no stranded region)", () => {
      const map = STATE_ADJACENCY.DD;
      const start = Object.keys(map)[0]!;
      const seen = new Set<string>([start]);
      const queue = [start];
      while (queue.length > 0) {
        for (const next of map[queue.pop()!] ?? []) {
          if (!seen.has(next)) {
            seen.add(next);
            queue.push(next);
          }
        }
      }
      expect([...seen].sort()).toEqual(Object.keys(map).sort());
    });
  });

  describe("unknown state IDs", () => {
    it("returns [] rather than throwing for missing state", () => {
      expect(adjacentStates("US", "ZZ")).toEqual([]);
    });
  });

  describe("US coverage", () => {
    it("includes all 50 states + DC (51 keys)", () => {
      const count = Object.keys(STATE_ADJACENCY.US).length;
      expect(count).toBe(51);
    });
  });

  describe("UK coverage", () => {
    it("includes all 12 UK regions", () => {
      const expected = [
        "LON",
        "SEE",
        "SWE",
        "EAE",
        "EMI",
        "WMI",
        "YHU",
        "NWE",
        "NEE",
        "SCO",
        "WAL",
        "NIR",
      ];
      expect(Object.keys(STATE_ADJACENCY.UK).sort()).toEqual([...expected].sort());
    });
  });

  describe("DE coverage", () => {
    it("includes all 16 Bundesländer", () => {
      const expected = [
        "BW",
        "BY",
        "BE",
        "BB",
        "BRE",
        "HH",
        "HE",
        "MV",
        "NI",
        "NW",
        "RP",
        "SL",
        "SN",
        "ST",
        "SH",
        "TH",
      ];
      expect(Object.keys(STATE_ADJACENCY.DE).sort()).toEqual([...expected].sort());
    });
  });

  describe("pre-existing map regression", () => {
    const expectedHashes = {
      US: "a55b76f6a7d6a306598eee674ce87e3c8023470475f1eff65d9f1a3993fb98e2",
      UK: "84d94ff76cbe19c26bff00acc2bb0a7e28235a8ca0650a79aa43a26a753aa7b5",
      DE: "b90125507666e35479502e98f1133036829ce08beb19118a3e61bdce26d3a057",
      JP: "e8fdc74be35036b2f81831fbe9c21dfc4122e949370b496350ee7ef1fc87cc3e",
      CN: "9dba610303f1f4d0743da4fe109d2de5bbcf4b4f24b89ccda064864280449e67",
      RU: "bba4abddee750c284631e8479eae5f49bba1d4d2ac4b0d0f445248917dd9a6a9",
      DD: "057f20ed1076098b4999facbb4c46d506e73caa091baa07ad99ed9ef81bfdc8c",
    } as const;

    for (const [country, expectedHash] of Object.entries(expectedHashes)) {
      it(`keeps the serialized ${country} map byte-unchanged`, () => {
        const actualHash = createHash("sha256")
          .update(JSON.stringify(STATE_ADJACENCY[country as keyof typeof expectedHashes]))
          .digest("hex");
        expect(actualHash).toBe(expectedHash);
      });
    }
  });
});
