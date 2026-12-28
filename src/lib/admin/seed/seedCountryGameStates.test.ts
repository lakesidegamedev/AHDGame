import { describe, expect, it } from "vitest";
import type { Db } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";
import { COUNTRY_ORDER } from "@/lib/constants/countries";
import { SHIPPING_PRESETS, tierFor } from "@/lib/world/eraRoster";
import { RP_ACTIVE_COUNTRIES, RP_DEMOTED_TO_BACKGROUND } from "@/lib/world/rp/rpModeManifest";
import {
  getPresetEnablementCountries,
  getPresetEnablementTier,
  seedCountryGameStates,
} from "./seedCountryGameStates";

describe("manifest-backed preset country enablement", () => {
  it("preserves the 1953 player, economy-preview, and hidden tiers", () => {
    expect(getPresetEnablementTier("1953-default", "UK")).toEqual({
      enabledForPlayers: true,
      economyPreview: false,
      status: "active",
    });
    expect(getPresetEnablementTier("1953-default", "FR")).toEqual({
      enabledForPlayers: true,
      economyPreview: false,
      status: "active",
    });
    expect(getPresetEnablementTier("1953-default", "JP")).toEqual({
      enabledForPlayers: false,
      economyPreview: true,
      status: "beta",
    });
    expect(getPresetEnablementTier("1953-default", "NG")).toEqual({
      enabledForPlayers: false,
      economyPreview: true,
      status: "beta",
    });
    expect(getPresetEnablementTier("1953-default", "IE")).toEqual({
      enabledForPlayers: true,
      economyPreview: false,
      status: "active",
    });
    expect(getPresetEnablementTier("1953-default", "PL")).toEqual({
      enabledForPlayers: true,
      economyPreview: false,
      status: "active",
    });
  });

  /**
   * Regression lock for the product decision of 2026-07-25 (#3712/#3723): the
   * Warsaw Pact six + Nigeria are Tier-1 full-autonomous in 1953. Every piece
   * of machinery behind them — `ensureEasternBlocAssemblyElections`,
   * `ensureNGElections`, `BLOC_CHAMBERS_1953` — is gated on
   * `countryGameStates.status ∈ {beta, active}` via `getCountryAccessFromDb`.
   * If the manifest ever regresses these entries to `hidden`, the seeder writes
   * `coming-soon` and every one of those spawners silently no-ops, exactly as
   * the pre-#3747 production world did. Assert all seven, not just PL.
   */
  it("seeds the Warsaw Pact six + Nigeria at a live status that unblocks their spawners", () => {
    for (const countryId of ["PL", "CS", "HU", "RO", "BG", "YU", "NG"] as const) {
      expect(["beta", "active"], countryId).toContain(
        getPresetEnablementTier("1953-default", countryId)?.status
      );
    }
  });

  it("keeps an open US out of the enablement map because it uses global GameState", () => {
    expect(getPresetEnablementTier("2019-default", "US")).toBeNull();
    expect(getPresetEnablementCountries("2019-default")).not.toContain("US");
  });

  it("closes the US to players in 1953 while keeping it simulated", () => {
    expect(getPresetEnablementTier("1953-default", "US")).toEqual({
      enabledForPlayers: false,
      economyPreview: true,
      status: "beta",
    });
  });

  /**
   * DELIBERATE REVERSAL. 2019 and 2023 used to return null so admin-managed
   * rows survived a reset. That is how 2019 drifted into six player countries
   * instead of three, so the roster now answers for every shipping preset.
   */
  it("no longer defers 2019 and 2023 to the config/admin fallback", () => {
    for (const preset of ["2019-default", "2023-default"] as const) {
      expect(getPresetEnablementCountries(preset), preset).not.toBeNull();
      expect(getPresetEnablementTier(preset, "UK"), preset).toEqual({
        enabledForPlayers: true,
        economyPreview: false,
        status: "active",
      });
    }
  });

  it("still writes no rows for the presets that seed no era", () => {
    for (const preset of ["empty", "2019-no-parties"] as const) {
      expect(getPresetEnablementCountries(preset), preset).toBeNull();
      expect(getPresetEnablementTier(preset, "UK"), preset).toBeNull();
    }
  });

  it("fails loudly for an unclassified preset", () => {
    // A typo must not become a silent no-op reset.
    expect(() => getPresetEnablementCountries("1968-default")).toThrow(/No world entity roster/);
  });

  it("seeds 1953 player countries when the readiness contract passes", async () => {
    const db = createMockDb();
    db.collection("countryGameStates");
    db.collectionMocks.countryGameStates!.updateOne.mockResolvedValue({
      matchedCount: 0,
      modifiedCount: 0,
      upsertedCount: 1,
    });
    await seedCountryGameStates(db as unknown as Db, "1953-default", 1953);
    expect(db.collectionMocks.countryGameStates!.updateOne).toHaveBeenCalled();
    const playerWrites = db.collectionMocks.countryGameStates!.updateOne.mock.calls.filter(
      (call) => call[1].$set.enabledForPlayers === true
    );
    expect(playerWrites.map((call) => call[0]._id).sort()).toEqual(
      ["AT", "BG", "CS", "DD", "DE", "FI", "FR", "GR", "HU"].concat([
        "IE",
        "IT",
        "PL",
        "RO",
        "RU",
        "SE",
        "TR",
        "UK",
        "YU",
      ])
    );
  });
});

describe("roster-driven enablement", () => {
  function collectWrites() {
    const db = createMockDb();
    db.collection("countryGameStates");
    db.collectionMocks.countryGameStates!.updateOne.mockResolvedValue({
      matchedCount: 0,
      modifiedCount: 0,
      upsertedCount: 1,
    });
    const writes = () =>
      db.collectionMocks
        .countryGameStates!.updateOne.mock.calls.map((call) => ({
          id: String(call[0]._id),
          set: call[1].$set as Record<string, unknown>,
        }))
        // An open US gets no row; the seeder only clears stale access fields.
        .filter((row) => row.set !== undefined);
    return { db, writes };
  }

  it("sets and clears the Soviet republic marker only when explicitly resetting", async () => {
    for (const [preset, requested, expected] of [
      ["1953-default", true, true],
      ["1979-default", true, true],
      ["1991-default", true, false],
      ["1953-default", false, false],
    ] as const) {
      const { db, writes } = collectWrites();
      await seedCountryGameStates(db as unknown as Db, preset, 1953, () => {}, {
        resetColdWarRepublicRegions: requested,
      });
      expect(writes().find((row) => row.id === "RU")?.set.ruColdWarRepublicRegions).toBe(expected);
      expect(
        writes()
          .filter((row) => row.id !== "RU")
          .every((row) => !("ruColdWarRepublicRegions" in row.set))
      ).toBe(true);
    }
    const { db, writes } = collectWrites();
    await seedCountryGameStates(db as unknown as Db, "1953-default", 1953);
    expect(writes().find((row) => row.id === "RU")?.set).not.toHaveProperty(
      "ruColdWarRepublicRegions"
    );
  });

  it("writes a row for every registered country except the US", async () => {
    const { db, writes } = collectWrites();
    await seedCountryGameStates(db as unknown as Db, "2019-default", 2019);
    expect(
      writes()
        .map((w) => w.id)
        .sort()
    ).toEqual(
      COUNTRY_ORDER.filter((c) => c !== "US")
        .map(String)
        .sort()
    );
  });

  it("marks DD absentInEra in 2019 and clears it in 1953", async () => {
    const a = collectWrites();
    await seedCountryGameStates(a.db as unknown as Db, "2019-default", 2019);
    expect(a.writes().find((w) => w.id === "DD")!.set).toMatchObject({
      absentInEra: true,
      enabledForPlayers: false,
      economyPreview: false,
    });

    const b = collectWrites();
    await seedCountryGameStates(b.db as unknown as Db, "1953-default", 1953);
    expect(b.writes().find((w) => w.id === "DD")!.set).toMatchObject({
      absentInEra: false,
      enabledForPlayers: true,
    });
  });

  it("marks promoted 2027 EU countries as non-background and clears the flag in other presets (#5702)", async () => {
    const a = collectWrites();
    await seedCountryGameStates(a.db as unknown as Db, "2027-default", 2027);
    expect(a.writes().find((w) => w.id === "IE")!.set).toMatchObject({
      backgroundCountry: false,
      absentInEra: false,
      enabledForPlayers: false,
      status: "beta",
    });
    expect(a.writes().find((w) => w.id === "UK")!.set).toMatchObject({
      backgroundCountry: false,
      enabledForPlayers: false,
      status: "beta",
    });

    const b = collectWrites();
    await seedCountryGameStates(b.db as unknown as Db, "2019-default", 2019);
    for (const w of b.writes()) expect(w.set, w.id).toMatchObject({ backgroundCountry: false });
  });

  it("opens JP to players in 1991 and 2019", async () => {
    for (const preset of ["1991-default", "2019-default"] as const) {
      const { db, writes } = collectWrites();
      await seedCountryGameStates(db as unknown as Db, preset, 2019);
      expect(writes().find((w) => w.id === "JP")!.set, preset).toMatchObject({
        enabledForPlayers: true,
        status: "active",
      });
    }
  });

  it("keeps the Warsaw Pact six live in 1953 so their spawners still fire", async () => {
    // Regression lock, same as the manifest-era test above: every spawner behind
    // these is gated on status in {beta, active}.
    const { db, writes } = collectWrites();
    await seedCountryGameStates(db as unknown as Db, "1953-default", 1953);
    for (const id of ["PL", "CS", "HU", "RO", "BG", "YU"]) {
      expect(writes().find((w) => w.id === id)!.set, id).toMatchObject({
        enabledForPlayers: true,
        economyPreview: false,
        status: "active",
      });
    }
  });

  it("clears the provisional Congress mandate with Soviet transition markers on reseeding", async () => {
    const { db } = collectWrites();
    await seedCountryGameStates(db as unknown as Db, "1991-default", 1991);
    const russian = db.collectionMocks.countryGameStates!.updateOne.mock.calls.find(
      (call) => call[0]._id === "RU"
    );
    expect(russian?.[1].$unset).toMatchObject({
      ruSovietSuccessionSinceTurn: "",
      ruProvisionalCongressSeats: "",
      ruPresidencySinceTurn: "",
      ruFederalAssemblySinceTurn: "",
    });
  });

  it("writes no US row where players may join it, and clears one an earlier era left", async () => {
    const { db, writes } = collectWrites();
    await seedCountryGameStates(db as unknown as Db, "1991-default", 1991);
    expect(writes().find((w) => w.id === "US")).toBeUndefined();
    const cleared = db.collectionMocks.countryGameStates!.updateOne.mock.calls.find(
      (call) => call[0]._id === "US"
    );
    expect(cleared?.[1]).toEqual({
      $unset: { enabledForPlayers: "", economyPreview: "", status: "" },
    });
    expect(cleared?.[2]).toBeUndefined();
  });

  it("writes a US row that closes it in 1953", async () => {
    const { db, writes } = collectWrites();
    await seedCountryGameStates(db as unknown as Db, "1953-default", 1953);
    expect(writes().find((w) => w.id === "US")!.set).toMatchObject({
      enabledForPlayers: false,
      status: "beta",
      absentInEra: false,
      backgroundCountry: false,
    });
  });

  it("writes nothing for the presets that seed no era", async () => {
    for (const preset of ["empty", "2019-no-parties"] as const) {
      const { db, writes } = collectWrites();
      await seedCountryGameStates(db as unknown as Db, preset, 2019);
      expect(writes(), preset).toEqual([]);
    }
  });

  it("refuses an unrecognised preset rather than silently seeding nothing", async () => {
    const { db } = collectWrites();
    await expect(seedCountryGameStates(db as unknown as Db, "1968-default", 1968)).rejects.toThrow(
      /No world entity roster/
    );
  });

  it("opens all 19 non-US Realpolitik Mode powers and demotes CA, PL, SE to background in 2027-default RP mode", async () => {
    const { db, writes } = collectWrites();
    await seedCountryGameStates(db as unknown as Db, "2027-default", 2027, () => {}, {
      regionMode: "rp",
    });
    const byId = new Map(writes().map((w) => [w.id, w]));
    const nonUsActive = RP_ACTIVE_COUNTRIES.filter((id) => id !== "US");
    expect(nonUsActive).toHaveLength(19);
    for (const id of nonUsActive) {
      expect(byId.get(id)?.set.enabledForPlayers, id).toBe(true);
    }
    for (const id of RP_DEMOTED_TO_BACKGROUND) {
      expect(byId.get(id)?.set.enabledForPlayers, id).toBe(false);
    }
  });
});

/**
 * The enablement accessors answer "what does this preset contain?", and callers
 * such as `seededCountryIdsForPreset` treat the answer as "what a reset
 * produces". A country the era does not contain belongs in neither.
 *
 * The pre-roster implementation got this for free: it read world-entity
 * manifest entries, and an absent country has none. Deriving from COUNTRY_ORDER
 * lost that, silently.
 */
describe("enablement accessors exclude countries the era does not contain", () => {
  it("omits East Germany from 1991 and later", () => {
    for (const preset of [
      "1991-default",
      "1999-default",
      "2007-default",
      "2019-default",
    ] as const) {
      expect(getPresetEnablementCountries(preset), preset).not.toContain("DD");
      expect(getPresetEnablementTier(preset, "DD"), preset).toBeNull();
    }
  });

  it("keeps East Germany in the Cold-War presets", () => {
    for (const preset of ["1953-default", "1979-default"] as const) {
      expect(getPresetEnablementCountries(preset), preset).toContain("DD");
      expect(getPresetEnablementTier(preset, "DD"), preset).not.toBeNull();
    }
  });

  it("omits Czechoslovakia and Yugoslavia once they have dissolved", () => {
    expect(getPresetEnablementCountries("2019-default")).not.toContain("CS");
    expect(getPresetEnablementCountries("2019-default")).not.toContain("YU");
    // Yugoslavia as Serbia and Montenegro survives to 2006, so 1999 keeps it.
    expect(getPresetEnablementCountries("1999-default")).toContain("YU");
  });

  it("returns exactly the non-absent registered countries", () => {
    for (const preset of SHIPPING_PRESETS) {
      const expected = COUNTRY_ORDER.filter(
        (id) => id !== "US" && tierFor(preset, id) !== "absent"
      );
      expect(getPresetEnablementCountries(preset), preset).toEqual(expected);
    }
  });
});
