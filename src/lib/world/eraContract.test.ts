import { describe, expect, it } from "vitest";
import {
  COUNTRY_CONFIGS,
  COUNTRY_ORDER,
  getCountryConfig,
  isPresidentialGovernmentType,
  type CountryId,
} from "@/lib/constants/countries";
import { getPresetSeats, seatGroupsFor } from "@/lib/seats/rules/historicalSeats";
import { RESET_PRESETS } from "@/lib/constants/historicalSeatsTables";
import { seatCountFor, seatsForCountry } from "@/lib/constants/presetSeatGroups";
import { getNationalBudgetSeedConfigsForPreset } from "@/lib/seeds/reference/budgets";
import { regionBundleFor } from "@/lib/admin/seedDiagnostic/regionBundles";
import { getBasePolicies } from "@/lib/seeds/reference/basePolicies";
import { partySeedsForPreset } from "@/lib/seeds/partySeedRegistry";
import { ERA_CONFIGS, type EraId } from "@/components/landing/eraThemes";
import {
  countriesByTier,
  isVacantChamber,
  SHIPPING_PRESETS,
  tierFor,
  vacantSeatsFor,
  type ShippingPreset,
} from "./eraRoster";
import { assessCountryReadiness } from "./countryReadinessContract";
import { getWorldEntityPresetManifest } from "./worldEntityManifest";

const eraOf = (preset: ShippingPreset): EraId => preset.slice(0, 4) as EraId;

/** S6: derived era standing consumers stay consistent with `tierFor`. */

/** Presets with an authored seat roster; the rest refuse to seat (seed contract). */
const SEATED_PRESETS = SHIPPING_PRESETS.filter((preset) => {
  try {
    seatGroupsFor(preset);
    return true;
  } catch {
    return false;
  }
});

describe("S6 — every roster consumer agrees with tierFor", () => {
  it("the world-entity manifest matches the roster for registered countries", () => {
    for (const preset of SHIPPING_PRESETS) {
      const manifest = getWorldEntityPresetManifest(preset);
      for (const country of COUNTRY_ORDER) {
        const tier = tierFor(preset, country);
        const entry = manifest.entries.find((e) => e.countryId === country);

        if (tier === "absent") {
          // Not a LIVE world entity in this era. The one thing it may still be
          // is a dissolved record: upstream's background roster keeps a state
          // that has ceased to exist so the world remembers it did, and marks
          // it `dissolved`/`hidden` rather than deleting the row.
          //
          // ⚠ A DISSOLVED ROW IS THE ONLY ALLOWED SURVIVOR. Anything else that
          // the roster calls absent must be gone: a `sovereign` East Germany in
          // a 2019 manifest is the exact defect this sub-project removed.
          if (entry) {
            expect(entry.status, `${preset}/${country}`).toBe("dissolved");
            expect(entry.legacyAccess, `${preset}/${country}`).toBe("hidden");
          }
          continue;
        }
        const expected =
          tier === "player" ? "player" : tier === "econ" ? "economy-preview" : "hidden";
        expect(entry?.legacyAccess, `${preset}/${country}`).toBe(expected);
      }
    }
  });

  it("the landing accessMap matches the roster", () => {
    for (const preset of SHIPPING_PRESETS) {
      const config = ERA_CONFIGS[eraOf(preset)];
      for (const [country, access] of Object.entries(config.accessMap)) {
        const tier = tierFor(preset, country as CountryId);
        expect(access.enabledForPlayers, `${preset}/${country}`).toBe(tier === "player");
        expect(access.economyPreview, `${preset}/${country}`).toBe(tier === "econ");
      }
    }
  });

  it("the landing nations[].tier matches the roster", () => {
    // A SECOND display authority beside accessMap. Deriving only accessMap
    // would leave this free to drift in exactly the way S6 exists to prevent.
    for (const preset of SHIPPING_PRESETS) {
      for (const nation of ERA_CONFIGS[eraOf(preset)].nations) {
        const tier = tierFor(preset, nation.id as CountryId);
        expect(nation.tier, `${preset}/${nation.id}`).toBe(tier);
      }
    }
  });

  it("the landing page never advertises a country absent from the era", () => {
    for (const preset of SHIPPING_PRESETS) {
      for (const nation of ERA_CONFIGS[eraOf(preset)].nations) {
        expect(tierFor(preset, nation.id as CountryId), `${preset}/${nation.id}`).not.toBe(
          "absent"
        );
      }
    }
  });

  it("the admin reset picker matches the roster, for presets it defines", () => {
    // Derived only for preset ids RESET_PRESETS already carries: there is no
    // 1999-default or 2007-default entry, and /api/admin/reset/presets returns
    // this array verbatim, so generating them would add two resets to the admin
    // picker as a side effect of a consistency check.
    for (const entry of RESET_PRESETS) {
      if (!(SHIPPING_PRESETS as readonly string[]).includes(entry.id)) continue;
      const preset = entry.id as ShippingPreset;
      const live = COUNTRY_ORDER.filter((c) => tierFor(preset, c) !== "absent");
      expect([...entry.countries].sort(), entry.id).toEqual([...live].sort());
    }
  });

  it("every shipping preset has a sphere-sponsor set", () => {
    // 2023-default had none, so isManifestSphereSponsor returned false for every
    // country in that preset and nothing could sponsor a sphere there.
    for (const preset of SHIPPING_PRESETS) {
      const manifest = getWorldEntityPresetManifest(preset);
      expect(
        manifest.entries.some((e) => e.sphere.canSponsor),
        preset
      ).toBe(true);
    }
  });

  it("no absent country is sphere-sponsor eligible", () => {
    // Future-proofing, and currently vacuous: the eligibility sets only hold
    // US/UK/RU/FR/CN/DE/JP, none of which is absent anywhere. It exists so the
    // pairing cannot silently break when either side changes.
    for (const preset of SHIPPING_PRESETS) {
      for (const entry of getWorldEntityPresetManifest(preset).entries) {
        if (!entry.countryId || tierFor(preset, entry.countryId) !== "absent") continue;
        expect(entry.sphere.canSponsor, `${preset}/${entry.countryId}`).toBe(false);
      }
    }
  });
});

/**
 * S2: live player/econ countries meet their tier contract under `assessCountryReadiness`.
 * `npp` is `historical-presence` in non-2027 presets (no parties/budgets/elections) and is
 * instead verified for roster/manifest agreement in S2b below.
 */
describe("S2 — live countries meet their tier's capability contract", () => {
  function s2Failures(preset: ShippingPreset): string[] {
    const out: string[] = [];
    for (const country of COUNTRY_ORDER) {
      const tier = tierFor(preset, country);
      if (tier !== "player" && tier !== "econ") continue;

      let report;
      try {
        report = assessCountryReadiness(country, preset);
      } catch (err) {
        // A registered country with no world entity is itself the finding: the
        // roster says this era contains it and the manifest disagrees.
        out.push(`${country} (${tier}): ${(err as Error).message}`);
        continue;
      }

      if (report.requirementStatus === "ready") continue;
      const blocking = report.requirementBlockers.map((blocker) => blocker.capabilityId);
      out.push(`${country} (${tier}): ${blocking.join(", ")}`);
    }
    return out;
  }

  /**
   * Authored eras must be clean, with the recorded exceptions below.
   *
   * Exact equality, not a floor: a NEW gap fails, and so does a gap someone has
   * FIXED without deleting its line. That is what keeps a known-debt list from
   * decaying into a permanently red test nobody reads.
   */
  const KNOWN_GAPS: Partial<Record<ShippingPreset, string[]>> = {
    // BR and NG are econ in the roster but historical-presence in the manifest outside 1953.
    "2019-default": ["BR (econ): fullAutonomousTier", "NG (econ): fullAutonomousTier"],
  };

  it.each(["1953-default", "1979-default", "1991-default", "2019-default"] as const)(
    "%s meets the contract, save for its recorded gaps",
    (preset) => {
      expect(s2Failures(preset)).toEqual(KNOWN_GAPS[preset] ?? []);
    }
  );

  /** Skeleton-era gaps (player budgets must never appear here; failures block preset reset). */
  const SKELETON_ERA_GAPS: Partial<Record<ShippingPreset, string[]>> = {
    "1999-default": [
      "BR (econ): partiesAuthored",
      "NG (econ): partiesAuthored",
      "FR (econ): partiesAuthored",
      "IT (econ): partiesAuthored",
      "ES (econ): partiesAuthored",
      "SE (econ): partiesAuthored",
      "TR (econ): partiesAuthored",
      "GR (econ): partiesAuthored",
      "AT (econ): partiesAuthored",
      "FI (econ): partiesAuthored",
    ],
    "2007-default": [
      "BR (econ): partiesAuthored",
      "NG (econ): partiesAuthored",
      "FR (econ): partiesAuthored",
      "IT (econ): partiesAuthored",
      "ES (econ): partiesAuthored",
      "SE (econ): partiesAuthored",
      "TR (econ): partiesAuthored",
      "GR (econ): partiesAuthored",
      "AT (econ): partiesAuthored",
      "FI (econ): partiesAuthored",
    ],
    // 2023 authors budgets for the western European economy-preview set but not
    // for the UK, Japan, Germany, Ireland or China, and Brazil and Nigeria carry
    // the same 1953-gated full-autonomous promotion gap as they do in 2019.
    "2023-default": [
      "BR (econ): fullAutonomousTier, partiesAuthored",
      "NG (econ): fullAutonomousTier, partiesAuthored",
    ],
    // BR and NG are in the background tier in 2027, so no econ gaps apply.
    "2027-default": [],
  };

  it.each(["1999-default", "2007-default", "2023-default", "2027-default"] as const)(
    "%s is a skeleton era, and its gaps are exactly the recorded ones",
    (preset) => {
      expect(s2Failures(preset)).toEqual(SKELETON_ERA_GAPS[preset] ?? []);
    }
  );
});

/**
 * The roster tier and the manifest simulation tier must agree on what a country
 * IS. This is the coverage `npp` keeps now the capability contract no longer
 * applies to it, and unlike that contract it can actually fail: it fails if
 * someone marks a coming-soon country full-autonomous, or leaves a playable one
 * as historical presence.
 */
const NPP_FULL_SIMULATION_PRESETS: ReadonlySet<ShippingPreset> = new Set(["2027-default"]);

describe("S2b — roster tier and simulation tier agree", () => {
  it("every player country is a full-autonomous entity", () => {
    for (const preset of SHIPPING_PRESETS) {
      const manifest = getWorldEntityPresetManifest(preset);
      for (const country of COUNTRY_ORDER) {
        if (tierFor(preset, country) !== "player") continue;
        const entry = manifest.entries.find((e) => e.countryId === country);
        expect(entry?.simulationTier, `${preset}/${country}`).toBe("full-autonomous");
      }
    }
  });

  it("no coming-soon country is a full-autonomous entity", () => {
    for (const preset of SHIPPING_PRESETS) {
      // In 2027, `npp` countries (UK, DE, JP, CN) run full simulation; coming-soon uses `background`.
      if (NPP_FULL_SIMULATION_PRESETS.has(preset)) continue;
      const manifest = getWorldEntityPresetManifest(preset);
      for (const country of COUNTRY_ORDER) {
        if (tierFor(preset, country) !== "npp") continue;
        const entry = manifest.entries.find((e) => e.countryId === country);
        expect(entry?.simulationTier, `${preset}/${country}`).not.toBe("full-autonomous");
      }
    }
  });
});

/**
 * S3a — a country the era does not contain has no authored data in it.
 *
 * MECHANISM: `countriesByTier(preset, "absent")` against the authored bundles.
 * Pure; no DB.
 *
 * Absence is the assertion nothing else makes. Every other check asks whether
 * data is PRESENT; `Partial<Record<CountryId, X>>` cannot express "must be empty
 * here", which is why East German parties were still being created in worlds set
 * after reunification.
 */
describe("S3a — absent countries carry no era data", () => {
  it("seeds no party for a country the era does not contain", () => {
    for (const preset of SHIPPING_PRESETS) {
      for (const country of countriesByTier(preset, "absent")) {
        expect(partySeedsForPreset(country, preset), `${preset}/${country}`).toEqual([]);
      }
    }
  });

  it("seeds no national budget for a country the era does not contain", () => {
    for (const preset of SHIPPING_PRESETS) {
      // Widened to string: the budget configs are keyed by a narrower
      // SupportedBudgetCountryId, and the whole point here is to ask about
      // countries outside it.
      const budgeted = new Set<string>(
        getNationalBudgetSeedConfigsForPreset(preset).map((c) => String(c.countryId))
      );
      for (const country of countriesByTier(preset, "absent")) {
        expect(budgeted.has(country), `${preset}/${country}`).toBe(false);
      }
    }
  });

  it("seats no chamber for a country the era does not contain", () => {
    // Seats key on officeType rather than countryId, so match through the
    // country's own configured chamber keys.
    for (const preset of SEATED_PRESETS) {
      const offices = new Set(getPresetSeats(preset).map((s) => String(s.officeType)));
      for (const country of countriesByTier(preset, "absent")) {
        const legislature = COUNTRY_CONFIGS[country]?.legislature;
        const chambers = [legislature?.lowerChamber?.key, legislature?.upperChamber?.key].filter(
          (k): k is string => Boolean(k)
        );
        for (const chamber of chambers) {
          expect(offices.has(chamber), `${preset}/${country}/${chamber}`).toBe(false);
        }
      }
    }
  });
});

/**
 * S3b: no preset carries a policy block for a country absent from its roster.
 * Era-content leakage (e.g. legacy bloc policies in 2019) is enforced by
 * `basePolicies/legislationVacuum.test.ts` since 2019 owns its policy file.
 */
describe("S3b — no preset carries a policy block for a country it lacks", () => {
  /**
   * Legislation ids are `<countryScope>_<topic>`, except for the legacy types
   * that carry no `countryScope` at all. `buildBasePolicies` attributes those to
   * the US, so their ids keep their original prefixes rather than gaining `us_`.
   */
  const US_LEGACY_PREFIXES = new Set(["resource", "senate"]);

  /** The USSR's policy blocks are keyed `su`; the world entity is `RU`. */
  const PREFIX_TO_COUNTRY: Record<string, CountryId> = { su: "RU" };

  it.each([...SHIPPING_PRESETS])("%s seeds only countries it contains", async (preset) => {
    const records = await getBasePolicies(preset);
    const prefixes = [...new Set(records.map((r) => r.legislationTypeId.split("_")[0]))];

    for (const prefix of prefixes) {
      if (US_LEGACY_PREFIXES.has(prefix)) continue;
      const countryId = PREFIX_TO_COUNTRY[prefix] ?? (prefix.toUpperCase() as CountryId);

      // A prefix that is not a CountryId at all can never be live, which is
      // exactly how `su` leaked into 2019 unnoticed for as long as it did.
      expect(
        COUNTRY_CONFIGS[countryId],
        `${preset}: policy prefix "${prefix}" is not a known country`
      ).toBeDefined();
      expect(tierFor(preset, countryId), `${preset}/${countryId}`).not.toBe("absent");
    }
  });
});

/** S5: presidential player countries seed an executive (`seatsForCountry` per preset/country). */
describe("S5 — presidential player countries seed an executive", () => {
  /**
   * 1979 is a recorded exception, and it is NOT the same gap.
   *
   * That preset seats no US anything - its per-state 1978 results are a separate
   * historical-data task - and, decisively, the `democrat` slug has no
   * SLUG_TO_NAME entry there, so a seeded Democratic president would fold to
   * "independent" via resolvePartyId. A fake independent president is worse than
   * an empty chair, so the vacancy stands until the 1979 US party roster exists.
   */
  const AUTHORED_VACANT_EXECUTIVE = new Set(["1979-default/US"]);

  it("every presidential player country has a president in every era", () => {
    const missing: string[] = [];
    for (const preset of SEATED_PRESETS) {
      for (const country of COUNTRY_ORDER) {
        if (tierFor(preset, country) !== "player") continue;
        if (!isPresidentialGovernmentType(getCountryConfig(country, preset).governmentType)) {
          continue;
        }
        const seats = seatsForCountry(preset, country);
        if (!seats.some((seat) => seat.officeType === "president")) {
          missing.push(`${preset}/${country}`);
        }
      }
    }
    expect(missing.filter((m) => !AUTHORED_VACANT_EXECUTIVE.has(m))).toEqual([]);
    // The exception must stay real: seed 1979 and this line fails until deleted.
    expect(missing).toEqual([...AUTHORED_VACANT_EXECUTIVE]);
  });

  it("pairs every seeded president with a vice president where the office exists", () => {
    // A president with no VP leaves the succession line empty.
    //
    // Brazil 1953 is a recorded exception, not an oversight: its own comment
    // explains that "the 1951-54 VP sat with PSP, which is not in the 1953 BR
    // party roster". Seeding one would mean inventing a party affiliation, so
    // the gap is named here instead of being papered over.
    const AUTHORED_WITHOUT_VP = new Set(["1953-default/BR"]);
    const missing: string[] = [];
    for (const preset of SEATED_PRESETS) {
      for (const country of COUNTRY_ORDER) {
        const seats = seatsForCountry(preset, country);
        if (!seats.some((s) => s.officeType === "president")) continue;
        const offices = getCountryConfig(country, preset).officeTypes ?? [];
        if (!offices.some((o) => o.key === "vicePresident")) continue;
        if (seats.some((s) => s.officeType === "vicePresident")) continue;
        missing.push(`${preset}/${country}`);
      }
    }
    expect(missing.filter((m) => !AUTHORED_WITHOUT_VP.has(m))).toEqual([]);
    // The exception must stay real: if BR ever gains a VP row, delete the entry.
    expect(missing).toEqual([...AUTHORED_WITHOUT_VP]);
  });
});

/**
 * S4: player chambers agree with `getCountryConfig(id, preset)`. Vacant-by-design
 * chambers must seat 0 so exemptions remain falsifiable.
 */
describe("S4 — player chambers agree with their era config", () => {
  const CHAMBERS: Partial<Record<CountryId, readonly string[]>> = {
    US: ["house", "senate"],
    UK: ["commons"],
    JP: ["shugiin", "sangiin"],
    CA: ["caCommons"],
  };

  function s4Failures(preset: ShippingPreset): string[] {
    const out: string[] = [];
    for (const country of COUNTRY_ORDER) {
      const tier = tierFor(preset, country);
      // 2027 NPP countries run full simulation with seated chambers.
      const seated =
        tier === "player" || (tier === "npp" && NPP_FULL_SIMULATION_PRESETS.has(preset));
      if (!seated) continue;
      for (const chamber of CHAMBERS[country] ?? []) {
        const seeded = seatCountFor(preset, country, chamber);
        if (isVacantChamber(preset, country, chamber)) {
          if (seeded !== 0) out.push(`${country}.${chamber}: vacant by design but seats ${seeded}`);
          continue;
        }
        const legislature = getCountryConfig(country, preset).legislature;
        const size =
          legislature?.lowerChamber?.key === chamber
            ? legislature.lowerChamber.seats
            : legislature?.upperChamber?.key === chamber
              ? legislature.upperChamber.seats
              : null;
        if (size == null) {
          out.push(`${country}.${chamber}: no chamber of that key in the config`);
          continue;
        }
        const vacant = vacantSeatsFor(preset, country, chamber);
        if (seeded + vacant !== size) {
          out.push(`${country}.${chamber}: seeded ${seeded} + vacant ${vacant} != config ${size}`);
        }
      }
    }
    return out;
  }

  /**
   * Starting state, exact-match so a FIXED gap fails too and the list cannot rot.
   * Tasks C3, C4 and C5 empty these; whatever survives is recorded debt.
   */
  const S4_KNOWN_GAPS: Partial<Record<ShippingPreset, string[]>> = {
    // 2027 Sangiin roster has 247 seats against a 248-seat config (do not pad or shrink config).
    "2027-default": ["JP.sangiin: seeded 247 + vacant 0 != config 248"],
    // The US House (C4) and the Commons (C5) are both FIXED. Every player
    // chamber now agrees with its era config except the two above.
  };

  it.each([...SEATED_PRESETS])("%s", (preset) => {
    expect(s4Failures(preset)).toEqual(S4_KNOWN_GAPS[preset] ?? []);
  });

  /** Pinned UK district sums per era so boundary shifts cannot drift silently. */
  const UK_DISTRICT_SUMS: Record<ShippingPreset, number> = {
    "1953-default": 625,
    "1979-default": 635,
    "1991-default": 650,
    "1999-default": 659,
    "2007-default": 646,
    "2019-default": 650,
    "2023-default": 650,
    // 2027 arrived with upstream's preset. Summed from ukRegions2027's twelve
    // houseDistricts values, not assumed from 2023: the two agree at 650 here,
    // but that is a fact about the authored bundle rather than a rule.
    "2027-default": 650,
  };

  it.each([...SHIPPING_PRESETS])("%s UK region districts", (preset) => {
    const bundle = regionBundleFor("UK", preset);
    expect(bundle, preset).not.toBeNull();
    const sum = bundle!.reduce((total, region) => total + (region.houseDistricts ?? 0), 0);
    expect(sum, preset).toBe(UK_DISTRICT_SUMS[preset]);
  });
});
