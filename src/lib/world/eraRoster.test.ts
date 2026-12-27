import { describe, expect, it } from "vitest";
import { COUNTRY_CONFIGS, COUNTRY_ORDER, type CountryId } from "@/lib/constants/countries";
import {
  backgroundCountriesFor,
  countriesByTier,
  ERA_ROSTER,
  isBackgroundInPreset,
  isRegisteredTier,
  SHIPPING_PRESETS,
  tierFor,
} from "./eraRoster";

const ALL = Object.keys(COUNTRY_CONFIGS) as CountryId[];

describe("S1 — era roster totality", () => {
  it("runs the 2027 world as two player, twenty-one NPP-run and eight background countries", () => {
    expect(countriesByTier("2027-default", "player")).toEqual(["US", "CA"]);
    expect([...countriesByTier("2027-default", "npp")].sort()).toEqual([
      "AU",
      "BR",
      "CN",
      "DE",
      "FR",
      "IN",
      "IR",
      "IT",
      "JP",
      "KR",
      "MX",
      "NG",
      "PL",
      "RU",
      "SA",
      "SE",
      "TR",
      "TW",
      "UK",
      "UKR",
      "ZA",
    ]);
    expect(countriesByTier("2027-default", "econ")).toEqual([]);
    expect([...countriesByTier("2027-default", "background")].sort()).toEqual(
      ["IE", "HU", "RO", "BG", "ES", "AT", "FI", "GR"].sort()
    );
    expect(isRegisteredTier("background")).toBe(true);
    expect(isBackgroundInPreset("2027-default", "FR")).toBe(false);
    expect(isBackgroundInPreset("2027-default", "BR")).toBe(false);
    expect(isBackgroundInPreset("2027-default", "PL")).toBe(false);
    expect(isBackgroundInPreset("2027-default", "TR")).toBe(false);
    expect(isBackgroundInPreset("2027-default", "IT")).toBe(false);
    expect(isBackgroundInPreset("2027-default", "SE")).toBe(false);
    expect(isBackgroundInPreset("2027-default", "NG")).toBe(false);
    expect(isBackgroundInPreset("2027-default", "ES")).toBe(true);
    expect(isBackgroundInPreset("2027-default", "IE")).toBe(true);
    expect(isBackgroundInPreset("2027-default", "RU")).toBe(false);
    expect(isBackgroundInPreset("2027-default", "UK")).toBe(false);
    expect(backgroundCountriesFor("2027-default")).toHaveLength(8);
  });

  it("leaves every other preset without background countries", () => {
    // 2019 is the reference: its tiers are unchanged by the 2027 background tier.
    expect(countriesByTier("2019-default", "player")).toEqual(["US", "UK", "JP"]);
    expect(tierFor("2019-default", "FR")).toBe("npp");
    expect(tierFor("2019-default", "IE")).toBe("econ");
    for (const preset of SHIPPING_PRESETS) {
      if (preset === "2027-default") continue;
      expect(countriesByTier(preset, "background"), preset).toEqual([]);
      expect(backgroundCountriesFor(preset), preset).toEqual([]);
    }
    expect(isBackgroundInPreset("2019-default", "FR")).toBe(false);
    expect(isBackgroundInPreset("empty", "FR")).toBe(false);
    expect(isBackgroundInPreset(undefined, "FR")).toBe(false);
  });

  it("covers every CountryId across every shipping preset", () => {
    expect(ALL).toHaveLength(43);
    // Deliberate tripwires, not incidental. Adding a preset or a country should
    // fail here first, so whoever adds one is made to check that the roster
    // covers it rather than letting `tierFor` quietly answer "absent" forever.
    // 2027 took this from seven to eight.
    expect(SHIPPING_PRESETS).toHaveLength(8);
    for (const preset of SHIPPING_PRESETS) {
      for (const country of ALL) {
        expect(["player", "econ", "npp", "background", "latent", "absent"]).toContain(
          tierFor(preset, country)
        );
      }
    }
  });

  it("never names a country in two tiers of the same preset", () => {
    for (const preset of SHIPPING_PRESETS) {
      const spec = ERA_ROSTER[preset];
      const named = [
        ...(spec.player ?? []),
        ...(spec.econ ?? []),
        ...(spec.npp ?? []),
        ...(spec.latent ?? []),
      ];
      expect(new Set(named).size, preset).toBe(named.length);
    }
  });

  it("only names real CountryIds", () => {
    for (const preset of SHIPPING_PRESETS) {
      const spec = ERA_ROSTER[preset];
      for (const id of [
        ...(spec.player ?? []),
        ...(spec.econ ?? []),
        ...(spec.npp ?? []),
        ...(spec.latent ?? []),
      ]) {
        expect(ALL, `${preset}/${id}`).toContain(id);
      }
    }
  });

  it("registered tiers are in COUNTRY_ORDER; latent and absent are not", () => {
    // The roster must AGREE with the registered set, in both directions.
    //
    // Earlier drafts asserted "non-absent implies registered", which read the
    // UKR/BLR/BAL latency as a bug and would have registered three countries
    // that are held back on purpose — see `countryLatency.test.ts` and
    // `scoWalInvisibility.test.ts`, which state they "ship at Poland's standing:
    // seeded and visible on the world map, not yet offered to players".
    const shouldBeRegistered: string[] = [];
    const shouldNotBeRegistered: string[] = [];
    for (const preset of SHIPPING_PRESETS) {
      for (const country of ALL) {
        const registered = COUNTRY_ORDER.includes(country);
        if (isRegisteredTier(tierFor(preset, country)) && !registered) {
          shouldBeRegistered.push(`${preset}/${country}`);
        }
        if (tierFor(preset, country) === "latent" && registered) {
          shouldNotBeRegistered.push(`${preset}/${country}`);
        }
      }
    }
    expect(shouldBeRegistered).toEqual([]);
    expect(shouldNotBeRegistered).toEqual([]);
  });

  it("latent means seeded but unregistered — BLR/BAL in the Cold-War eras only", () => {
    // The Warsaw-Pact seed pack runs behind `isEasternBlocEra`. UKR is now
    // registered in COUNTRY_ORDER (independent in 2027), while BLR/BAL stay latent.
    for (const preset of ["1953-default", "1979-default"] as const) {
      expect([...countriesByTier(preset, "latent")].sort(), preset).toEqual(["BAL", "BLR"]);
    }
    expect(tierFor("1953-default", "UKR"), "1953-default/UKR").toBe("econ");
    expect(tierFor("1979-default", "UKR"), "1979-default/UKR").toBe("npp");
    for (const preset of ["1991-default", "2019-default"] as const) {
      expect(countriesByTier(preset, "latent"), preset).toEqual([]);
      for (const id of ["UKR", "BLR", "BAL"] as const) {
        expect(tierFor(preset, id), `${preset}/${id}`).toBe("absent");
      }
    }
  });

  it("US, UK and JP are the player countries in 1991 and 2019", () => {
    for (const preset of ["1991-default", "2019-default"] as const) {
      expect([...countriesByTier(preset, "player")].sort(), preset).toEqual(["JP", "UK", "US"]);
    }
  });

  it("DD is absent after reunification and present in the divided eras", () => {
    expect(tierFor("1991-default", "DD")).toBe("absent");
    expect(tierFor("2019-default", "DD")).toBe("absent");
    expect(tierFor("1953-default", "DD")).not.toBe("absent");
    expect(tierFor("1979-default", "DD")).not.toBe("absent");
  });

  it("the seven detailed 1991 federation and transition countries run autonomous economies", () => {
    for (const country of ["RU", "PL", "CS", "HU", "RO", "BG", "YU"] as const) {
      expect(tierFor("1991-default", country)).toBe("econ");
    }
  });

  it("dissolved federations go absent from the preset after they ceased", () => {
    // CS dissolved 31 Dec 1992; YU, as Serbia and Montenegro, survived to 2006.
    // Both are registered countries, so they step from `econ` to `absent`.
    // (BAL is not here: it is unregistered, so it steps from `latent` to
    // `absent` instead — covered by the latent case above.)
    expect(tierFor("1991-default", "CS")).toBe("econ");
    expect(tierFor("1999-default", "CS")).toBe("absent");

    expect(tierFor("1991-default", "YU")).toBe("econ");
    expect(tierFor("1999-default", "YU")).toBe("npp");
    expect(tierFor("2007-default", "YU")).toBe("absent");
  });

  it("SCO and WAL are absent everywhere — latent until secession actuates", () => {
    for (const preset of SHIPPING_PRESETS) {
      expect(tierFor(preset, "SCO"), preset).toBe("absent");
      expect(tierFor(preset, "WAL"), preset).toBe("absent");
    }
  });

  it("RCA is absent everywhere: latent until a California referendum actuates", () => {
    for (const preset of SHIPPING_PRESETS) expect(tierFor(preset, "RCA"), preset).toBe("absent");
  });

  it("NEN is absent everywhere: latent until a New England referendum actuates", () => {
    for (const preset of SHIPPING_PRESETS) expect(tierFor(preset, "NEN"), preset).toBe("absent");
  });

  it("RTX is absent everywhere: latent until a Texas referendum actuates", () => {
    for (const preset of SHIPPING_PRESETS) expect(tierFor(preset, "RTX"), preset).toBe("absent");
  });

  it("AB is absent everywhere: latent until an Alberta referendum actuates", () => {
    for (const preset of SHIPPING_PRESETS) expect(tierFor(preset, "AB"), preset).toBe("absent");
  });

  it("QC is absent everywhere: latent until a Quebec referendum actuates", () => {
    for (const preset of SHIPPING_PRESETS) expect(tierFor(preset, "QC"), preset).toBe("absent");
  });
});

/**
 * The roster is replacing the world-entity manifest as the source of era
 * standing, so before anything derives from it, it has to be a FAITHFUL
 * replacement: identical to the manifest everywhere except where this
 * sub-project deliberately changes the answer.
 *
 * This caught three real defects when it was first written — the 1953 Warsaw
 * Pact six demoted from economy-preview to npp (which would have silently
 * no-opped every one of their election spawners, all gated on
 * `status in {beta, active}`), Spain promoted out of its 1953 sphere-macro
 * demotion, and eight European countries demoted across 1999/2007. All three
 * came from hand-writing tiers instead of deriving them.
 */
describe("roster is a faithful replacement for the manifest", () => {
  /** Divergences this sub-project intends. Anything else is a defect. */
  const INTENDED = new Set<string>([
    // Japan is promoted to player in every modern preset (spec §2.1(1)).
    "1991-default/JP",
    "1999-default/JP",
    "2007-default/JP",
  ]);

  it("matches the manifest except where a change is declared", async () => {
    const { getWorldEntityPresetManifest } = await import("./worldEntityManifest");
    const divergences: string[] = [];

    for (const preset of SHIPPING_PRESETS) {
      const manifest = getWorldEntityPresetManifest(preset);
      // 2019/2023 manifests are entirely `config-fallback` — era-blind, and the
      // defect this sub-project exists to fix. Nothing to compare against.
      if (manifest.entries.every((e) => e.legacyAccess === "config-fallback")) continue;

      for (const country of COUNTRY_ORDER) {
        const entry = manifest.entries.find((e) => e.countryId === country);
        // A country the manifest omits entirely is one of the gaps being
        // closed; the roster classifying it is the point.
        if (!entry) continue;
        // A dissolved state is recorded by the manifest and absent from the
        // roster on purpose: the row is history, the tier is playability. They
        // are answering different questions, so this is not a divergence.
        if (entry.status === "dissolved") continue;

        const tier = tierFor(preset, country);
        const expected =
          tier === "player"
            ? "player"
            : tier === "econ"
              ? "economy-preview"
              : tier === "npp" || tier === "background"
                ? "hidden"
                : null;
        if (expected !== entry.legacyAccess && !INTENDED.has(`${preset}/${country}`)) {
          divergences.push(`${preset}/${country}: roster=${tier} manifest=${entry.legacyAccess}`);
        }
      }
    }

    expect(divergences).toEqual([]);
  });
});
