import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { State } from "@/lib/db/types/state";
import type { HistoricalSeat } from "@/lib/seats/historicalSeat";
import { seatGroupsFor } from "@/lib/seats/rules/historicalSeats";
import { nppCorpSpawnPlan } from "@/lib/admin/seed/seedNppCorporations";
import { createMockDb } from "@/lib/test-utils/mockDb";
import {
  isRpBackgroundCountry,
  isRpRegionId,
  RP_ACTIVE_COUNTRIES,
  RP_CAPITAL_STATES,
  RP_DEMOTED_TO_BACKGROUND,
  RP_MACRO_REGIONS,
  RP_PRESET_ID,
  rpRegionsForCountry,
} from "./rpModeManifest";
import { rollupStatesForRp } from "./rpRegionRollup";
import { buildRpSourceStateCountryMap, remapHistoricalSeatsForRp } from "./rpHistoricalSeats";

const spawnNppCorporation = vi.fn();
const issueCharter = vi.fn();

vi.mock("@/lib/admin/spawnNppCorporation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/admin/spawnNppCorporation")>();
  return {
    ...actual,
    spawnNppCorporation: (...args: unknown[]) => spawnNppCorporation(...args),
  };
});

vi.mock("@/lib/banking/charter", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/banking/charter")>();
  return {
    ...actual,
    getCharterCapitalRequirement: vi.fn(async () => 10_000_000),
    issueCharter: (...args: unknown[]) => issueCharter(...args),
  };
});

vi.mock("@/lib/banking/separationLaw", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/banking/separationLaw")>();
  return {
    ...actual,
    getLegalCharterTypes: vi.fn(async () => ["retail"]),
    loadLegalCharterTypesForCountries: vi.fn(
      async (_db: unknown, countryIds: readonly CountryId[]) =>
        new Map(countryIds.map((id) => [id, ["retail"]]))
    ),
  };
});

vi.mock("@/lib/currency/gdpAnchorRate", () => ({
  loadWorldEraUnitScale: vi.fn(async () => 1),
  loadWorldPreset: vi.fn(async () => RP_PRESET_ID),
}));

vi.mock("@/lib/economy/queries/privateEnterpriseGate", () => ({
  loadPrivateEnterpriseBlockedCountries: vi.fn(async () => new Set<CountryId>()),
}));

import { seedNpcBanks } from "@/lib/banking/npcBanks";

function buildSourceStatesFromManifest(): State[] {
  const rows: State[] = [];
  for (const countryId of RP_ACTIVE_COUNTRIES) {
    for (const def of rpRegionsForCountry(countryId)) {
      const sourceIds =
        def.members === "*" ? [`${countryId}_SRC_1`, `${countryId}_SRC_2`] : def.members;
      for (const sourceId of sourceIds) {
        rows.push({
          _id: sourceId,
          countryId: countryId as CountryId,
          name: sourceId,
          population: 1_000_000,
          gdp: 10_000,
          houseDistricts: 10,
          stateSenateSeats: 5,
          region: def.name,
        });
      }
    }
  }
  return rows;
}

describe("RP reset pipeline integration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    spawnNppCorporation.mockImplementation(
      async (
        _db: unknown,
        input: { name: string; countryId: string; headquartersState: string }
      ) => ({
        corporationId: new ObjectId().toString(),
        name: input.name,
        countryId: input.countryId,
        headquartersState: input.headquartersState,
      })
    );
    issueCharter.mockResolvedValue({ ok: true });
  });

  it("rolls up 20 active nations into 28 macro-regions with zero demoted CA/PL/SE regions", () => {
    const sourceStates = buildSourceStatesFromManifest();
    const rolledByCountry = new Map<string, State[]>();
    const allRolled: State[] = [];

    for (const countryId of RP_ACTIVE_COUNTRIES) {
      const countrySources = sourceStates.filter((s) => s.countryId === countryId);
      const rolled = rollupStatesForRp(countryId, countrySources);
      rolledByCountry.set(countryId, rolled);
      allRolled.push(...rolled);
    }

    expect(RP_ACTIVE_COUNTRIES).toHaveLength(20);
    expect(rolledByCountry.size).toBe(20);
    expect(allRolled).toHaveLength(28);
    expect(allRolled.every((s) => isRpRegionId(s._id))).toBe(true);
    for (const demoted of RP_DEMOTED_TO_BACKGROUND) {
      expect(isRpBackgroundCountry(RP_PRESET_ID, demoted, "rp")).toBe(true);
      expect(allRolled.some((s) => s.countryId === demoted)).toBe(false);
    }
  });

  it("remaps real 2027-default seat groups with zero suppressed/stale/mis-tagged seats", () => {
    const groups = seatGroupsFor(RP_PRESET_ID);
    const allSeatsWithOwner: { countryId: CountryId; seat: HistoricalSeat }[] = [];
    const perCountryMap = new Map<string, CountryId>();
    const ambiguous = new Set<string>();
    const explicit = buildRpSourceStateCountryMap();

    for (const [rawCid, groupSeats] of Object.entries(groups)) {
      if (!groupSeats) continue;
      const cid = rawCid as CountryId;
      for (const seat of groupSeats) {
        allSeatsWithOwner.push({ countryId: cid, seat });
        const prev = perCountryMap.get(seat.state);
        if (prev && prev !== cid) {
          ambiguous.add(seat.state);
        } else if (!ambiguous.has(seat.state)) {
          perCountryMap.set(seat.state, cid);
        }
      }
    }
    for (const code of ambiguous) perCountryMap.delete(code);
    for (const [stateId, cid] of explicit) {
      if (!perCountryMap.has(stateId) && !ambiguous.has(stateId)) {
        perCountryMap.set(stateId, cid);
      }
    }

    // Disambiguate colliding codes by checking remapHistoricalSeatsForRp per country map.
    const remappedAll: { owner: CountryId; seat: HistoricalSeat }[] = [];
    for (const [rawCid, groupSeats] of Object.entries(groups)) {
      if (!groupSeats) continue;
      const cid = rawCid as CountryId;
      const countryStateMap = new Map(perCountryMap);
      for (const seat of groupSeats) {
        countryStateMap.set(seat.state, cid);
      }
      const remapped = remapHistoricalSeatsForRp(groupSeats, countryStateMap);
      for (const seat of remapped) {
        remappedAll.push({ owner: cid, seat });
      }
    }

    // No demoted/background officials.
    for (const demoted of RP_DEMOTED_TO_BACKGROUND) {
      expect(remappedAll.some((row) => row.owner === demoted)).toBe(false);
    }

    // No US senators, governors, or state senators; US House sums to 435 across 4 regions.
    const usRows = remappedAll.filter((row) => row.owner === "US").map((row) => row.seat);
    expect(usRows.some((s) => s.officeType === "senate")).toBe(false);
    expect(usRows.some((s) => s.officeType === "governor")).toBe(false);
    expect(usRows.some((s) => s.officeType === "stateSenate")).toBe(false);
    const usHouse = usRows.filter((s) => s.officeType === "house");
    expect(new Set(usHouse.map((s) => s.state))).toEqual(
      new Set(["US_NE", "US_MW", "US_S", "US_W"])
    );
    expect(usHouse.reduce((sum, s) => sum + (s.seatsHeld ?? 1), 0)).toBe(435);

    // Zero officials in deleted old state IDs, and zero foreign seats mis-tagged with US ids.
    const validRpIds = new Set(
      Object.values(RP_MACRO_REGIONS)
        .flat()
        .map((def) => def.id)
    );
    const activeSet = new Set<string>(RP_ACTIVE_COUNTRIES);
    for (const { owner, seat } of remappedAll) {
      expect(activeSet.has(owner)).toBe(true);
      expect(seat.state === owner || validRpIds.has(seat.state)).toBe(true);
      if (owner !== "US") {
        expect(seat.state).not.toBe("US");
        expect(seat.state.startsWith("US_")).toBe(false);
      }
    }
  });

  it("excludes demoted CA/PL/SE from corp spawn plan and resolves RP_CAPITAL_STATES in seedNpcBanks", async () => {
    const corpPlan = nppCorpSpawnPlan(RP_PRESET_ID, 2027, "rp");
    expect(corpPlan.length).toBeGreaterThan(0);
    for (const demoted of RP_DEMOTED_TO_BACKGROUND) {
      expect(corpPlan.some((entry) => entry.countryId === demoted)).toBe(false);
    }
    for (const entry of corpPlan) {
      expect(entry.hqState).toBe(RP_CAPITAL_STATES[entry.countryId]);
      expect(isRpRegionId(entry.hqState)).toBe(true);
    }

    const db = createMockDb();
    db.collection("gameState").findOne.mockResolvedValue({
      _id: "current",
      preset: RP_PRESET_ID,
      regionMode: "rp",
    });
    const capitalRows = RP_ACTIVE_COUNTRIES.map((cid) => ({
      _id: RP_CAPITAL_STATES[cid],
      countryId: cid,
    }));
    const capitalById = new Map(capitalRows.map((row) => [row._id, row]));
    db.collection("states").findOne.mockImplementation(
      async (filter: { _id?: string }) => capitalById.get(filter._id ?? "") ?? null
    );
    db.collection("states").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue(capitalRows),
    });
    db.collection("corporations").findOne.mockResolvedValue(null);
    db.collection("corporations").find.mockReturnValue({
      toArray: vi.fn().mockResolvedValue([]),
    });
    db.collection("corporations").updateOne.mockResolvedValue({ modifiedCount: 1 });

    const bankResult = await seedNpcBanks(db as unknown as Db, () => {}, "rp");
    expect(bankResult.excludedMissingState).toEqual([]);
    expect(bankResult.charterFailures).toBe(0);

    const spawnedCountries = new Set<string>();
    for (const call of spawnNppCorporation.mock.calls) {
      const input = call[1] as { countryId: string; headquartersState: string };
      spawnedCountries.add(input.countryId);
      expect(input.headquartersState).toBe(RP_CAPITAL_STATES[input.countryId]);
      expect(isRpRegionId(input.headquartersState)).toBe(true);
    }
    for (const demoted of RP_DEMOTED_TO_BACKGROUND) {
      expect(spawnedCountries.has(demoted)).toBe(false);
    }
    expect(spawnedCountries.size).toBe(RP_ACTIVE_COUNTRIES.length);
  });
});
