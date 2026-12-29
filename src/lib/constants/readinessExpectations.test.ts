import { describe, expect, it } from "vitest";
import { expectedRegionCount, regionBundleFor } from "@/lib/admin/seedDiagnostic/regionBundles";
import { SHIPPING_PRESETS } from "@/lib/world/eraRoster";
import type { CountryId } from "./countries";
import { COUNTRY_READINESS_EXPECTATIONS } from "./countryReadinessExpectations";
import { getReadinessExpectations } from "./readinessExpectations";

describe("getReadinessExpectations", () => {
  it("returns null for a country with no authored entry", () => {
    expect(getReadinessExpectations("SCO", "2019-default")).toBeNull();
  });

  /**
   * Faithful replacement. A derivation that silently changes what the game
   * already expects is a defect, not a refactor, and only a pinned comparison
   * makes that visible. This is the technique that caught the roster/manifest
   * divergence in Plan A.
   *
   * The baseline is what `buildCountryReadinessReport` computes today, NOT the
   * raw authored entry: that function has preferred `expectedRegionCount(id,
   * preset)` over the authored `regionCount` since era-awareness was added to
   * it, falling back to the entry only when no preset resolves. Pinning against
   * the raw entry would assert a number production stopped using.
   *
   * Japan and Brazil are why this distinction matters. Their entries claim 47
   * prefectures and 27 states while `jpRegions` and `brRegions` seed 8 and 5, so
   * the two baselines genuinely disagree, in every era. The seed bundle is the
   * truth for a diagnostic that counts seeded rows.
   *
   * `partyRoster` and `partyMin` are deliberately not pinned: the authored
   * roster is prose ("Democratic, Republican") and the derived one is
   * abbreviations read from the seed modules. The cases below assert the derived
   * roster's behaviour instead.
   */
  it("reproduces what the admin report already computes, for every preset", () => {
    for (const preset of SHIPPING_PRESETS) {
      for (const id of Object.keys(COUNTRY_READINESS_EXPECTATIONS) as CountryId[]) {
        const authored = COUNTRY_READINESS_EXPECTATIONS[id]!;
        const derived = getReadinessExpectations(id, preset)!;
        const eraRegions = expectedRegionCount(id, preset);
        const where = `${preset}/${id}`;
        const demographicOffset = authored.regionCount - authored.demographicsCount;
        const metricsOffset = authored.regionCount - authored.stateMetricsCount;

        expect(derived.regionCount, where).toBe(eraRegions ?? authored.regionCount);
        expect(derived.demographicsCount, where).toBe(
          preset === "1991-default" && id === "RU"
            ? eraRegions
            : eraRegions === null
              ? authored.demographicsCount
              : eraRegions - demographicOffset
        );
        expect(derived.stateMetricsCount, where).toBe(
          preset === "1991-default" && id === "RU"
            ? eraRegions
            : eraRegions === null
              ? authored.stateMetricsCount
              : eraRegions - metricsOffset
        );

        // Everything else is judgment, not a count, and passes through
        // untouched — except where an era override records that the authored
        // entry assumes another era's chambers or an empty opening chamber.
        const jp1953 = preset === "1953-default" && id === "JP";
        const seatOverride = preset === "1991-default" && id === "JP";
        expect(derived.seatMin, where).toBe(jp1953 ? 0 : seatOverride ? 764 : authored.seatMin);
        expect(derived.seatNote, where).toBe(
          jp1953
            ? "Both chambers are vacant at the 1953 start; the first election fills them."
            : seatOverride
              ? "Expected ≥764 (512 Shugiin + 252 Sangiin, pre-1994 Diet)"
              : authored.seatNote
        );
        const de2027 = preset === "2027-default" && id === "DE";
        const de1991 = preset === "1991-default" && id === "DE";
        const ru1991 = preset === "1991-default" && id === "RU";
        expect(derived.nppMin, where).toBe(
          ru1991 || jp1953 ? 0 : de2027 || de1991 ? 177 : authored.nppMin
        );
        expect(derived.officialMin, where).toBe(ru1991 || jp1953 ? 0 : authored.officialMin);
        expect(derived.statePartyOrgMin, where).toBe(
          de1991 ? 70 : de2027 ? 96 : jp1953 ? 32 : authored.statePartyOrgMin
        );
        expect(derived.legislationTypesMin, where).toBe(authored.legislationTypesMin);
        expect(derived.stateMetricsFilter, where).toEqual(
          ru1991
            ? {
                countryId: id,
                _id: { $in: regionBundleFor(id, preset)!.map((region) => region._id) },
              }
            : authored.stateMetricsFilter
        );
      }
    }
  });

  it("tracks Germany's region count across reunification", () => {
    // 11 western Laender before 1990, 16 after. A flat expectation reports a
    // correct 1953 seed as incomplete.
    expect(getReadinessExpectations("DE", "1953-default")!.regionCount).toBe(11);
    expect(getReadinessExpectations("DE", "1991-default")!.regionCount).toBe(16);
  });

  it("requires demographics and metrics for every January 1991 Soviet region", () => {
    const expectation = getReadinessExpectations("RU", "1991-default")!;
    expect(expectation.regionCount).toBe(24);
    expect(expectation.demographicsCount).toBe(expectation.regionCount);
    expect(expectation.stateMetricsCount).toBe(expectation.regionCount);
  });

  it("stops asserting the CPSU in a post-Soviet world", () => {
    // The defect this whole task exists for: RU passed partiesAuthored in 2019
    // by asserting a party whose seeds are gated to 1953 and 1979.
    const soviet = getReadinessExpectations("RU", "1979-default")!;
    const modern = getReadinessExpectations("RU", "2019-default")!;
    expect(soviet.partyRoster).toContain("CPSU");
    expect(modern.partyRoster).not.toContain("CPSU");
    expect(modern.partyMin).toBeGreaterThan(0);
  });

  it("does not require a Soviet one-party leader-confidence state in 1991 Russia", () => {
    expect(getReadinessExpectations("RU", "1979-default")!.extras).toHaveLength(2);
    expect(getReadinessExpectations("RU", "1991-default")!.extras).toHaveLength(1);
  });

  it("empties the roster for a country the era does not contain", () => {
    const dd = getReadinessExpectations("DD", "2019-default")!;
    expect(dd.partyMin).toBe(0);
    expect(dd.partyRoster).toBe("");
  });

  it("keeps the authored region count where no era bundle is registered", () => {
    // Poland has no FULL_ERA_REGION_BUNDLES entry, so expectedRegionCount
    // returns null and the authored number stands rather than collapsing to 0.
    const authored = COUNTRY_READINESS_EXPECTATIONS.PL!;
    expect(getReadinessExpectations("PL", "1953-default")!.regionCount).toBe(authored.regionCount);
  });

  it("preserves an authored offset between region and demographic counts", () => {
    // RU carries 17 regions but 14 demographic rows, because Ukraine,
    // Byelorussia and the Baltics are checked under their own entries. The
    // offset must survive derivation rather than being flattened.
    const authored = COUNTRY_READINESS_EXPECTATIONS.RU!;
    const derived = getReadinessExpectations("RU", "1979-default")!;
    expect(authored.regionCount - authored.demographicsCount).toBe(3);
    expect(derived.regionCount - derived.demographicsCount).toBe(3);
  });
});
