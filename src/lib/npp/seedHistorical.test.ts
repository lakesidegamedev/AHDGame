/**
 * Static assertions that every party slug used in `getPresetSeats(preset)`
 * for the supported presets either:
 *   - is in INDEPENDENT_SLUGS (intentionally folds to independent), OR
 *   - has a SLUG_TO_NAME entry, AND
 *   - the mapped party name exists in the preset-eligible party roster.
 *
 * These tests catch silent slug-resolution failures (party becomes
 * independent because the slug isn't mapped) without needing a live DB.
 */

import { SeedContractError } from "@/lib/seeds/contract/seedContractError";
import { describe, expect, it } from "vitest";
import { SLUG_TO_NAME, INDEPENDENT_SLUGS, buildOfficeType } from "./seedHistorical";
import { getPresetSeats, seatGroupsFor } from "@/lib/seats/rules/historicalSeats";
import { politicalParties as usParties } from "@/lib/seeds/reference/politicalParties";
import { ukParties } from "@/lib/countries/uk/data/ukParties";
import { jpParties } from "@/lib/countries/jp/data/jpParties";
import { deParties } from "@/lib/countries/de/data/deParties";
import { brParties } from "@/lib/countries/br/data/brParties";
import { frParties } from "@/lib/countries/fr/data/frParties";
import { ieParties } from "@/lib/countries/ie/data/ieParties";
import { cnParties } from "@/lib/countries/cn/data/cnParties";
import { ruParties } from "@/lib/countries/ru/data/ruParties";
import { ddParties } from "@/lib/countries/dd/data/ddParties";
import { huParties } from "@/lib/countries/hu/data/huParties";
import { plParties } from "@/lib/countries/pl/data/plParties";
import { roParties } from "@/lib/countries/ro/data/roParties";
import { yuParties } from "@/lib/countries/yu/data/yuParties";
import { bgParties } from "@/lib/countries/bg/data/bgParties";
import { blrParties } from "@/lib/countries/blr/data/blrParties";
import { csParties } from "@/lib/countries/cs/data/csParties";
import { balParties } from "@/lib/countries/bal/data/balParties";
import { caParties } from "@/lib/countries/ca/data/caParties";
import { uaParties } from "@/lib/countries/ukr/data/uaParties";
import { ukrParties2027 } from "@/lib/countries/ukr/data/ukrParties2027";
import { trParties } from "@/lib/countries/tr/data/trParties";
import { itParties } from "@/lib/countries/it/data/itParties";
import { seParties } from "@/lib/countries/se/data/seParties";
import { ngParties } from "@/lib/countries/ng/data/ngParties";
import { inParties } from "@/lib/countries/in/data/inParties";
import { auParties } from "@/lib/countries/au/data/auParties";
import { krParties } from "@/lib/countries/kr/data/krParties";
import { twParties } from "@/lib/countries/tw/data/twParties";
import { saParties } from "@/lib/countries/sa/data/saParties";
import { irParties } from "@/lib/countries/ir/data/irParties";
import { arParties } from "@/lib/countries/ar/data/arParties";
import { mxParties } from "@/lib/countries/mx/data/mxParties";
import { zaParties } from "@/lib/countries/za/data/zaParties";
import { isPartyValidForPreset } from "@/lib/seeds/ensureDefaultParties";
import type { PartySeed } from "@/lib/seeds/reference/politicalParties";

const ALL_PARTIES: PartySeed[] = [
  ...usParties,
  ...ukParties,
  ...jpParties,
  ...deParties,
  ...brParties,
  ...frParties,
  ...ieParties,
  ...cnParties,
  ...ruParties,
  ...ddParties,
  ...huParties,
  ...plParties,
  ...roParties,
  ...yuParties,
  ...bgParties,
  ...blrParties,
  ...csParties,
  ...balParties,
  ...caParties,
  ...uaParties,
  ...ukrParties2027,
  ...trParties,
  ...itParties,
  ...seParties,
  ...ngParties,
  ...inParties,
  ...auParties,
  ...krParties,
  ...twParties,
  ...saParties,
  ...irParties,
  ...mxParties,
  ...zaParties,
  ...arParties,
];

function partyNamesForPreset(preset: string): Set<string> {
  return new Set(ALL_PARTIES.filter((p) => isPartyValidForPreset(p, preset)).map((p) => p.name));
}

function slugsInPreset(preset: string): Set<string> {
  const seats = getPresetSeats(preset);
  return new Set(seats.map((s) => s.party));
}

describe("seedHistorical slug resolution", () => {
  it("preserves each US Senate class in the incumbent office", () => {
    const senate = seatGroupsFor("2027-default").US!.filter((s) => s.officeType === "senate");
    expect(senate).toHaveLength(100);
    for (const seat of senate)
      expect(buildOfficeType(seat)).toMatchObject({
        type: "senate",
        state: seat.state,
        senateClass: seat.senateClass,
      });
  });
  it("1991-default: every party slug in getPresetSeats resolves to a seeded preset-valid party or is whitelisted independent", () => {
    const slugs = slugsInPreset("1991-default");
    const validNames = partyNamesForPreset("1991-default");
    const unresolved: string[] = [];
    for (const slug of slugs) {
      if (INDEPENDENT_SLUGS.has(slug)) continue;
      // US bare-slug exception: 1991/2019 US historical arrays use "democrat" /
      // "republican" rather than "us_democrat" / "us_republican". Both resolve
      // via the runtime regex fallback to "Democratic Party" / "Republican Party".
      if (slug === "democrat") {
        if (!validNames.has("Democratic Party")) unresolved.push(slug);
        continue;
      }
      if (slug === "republican") {
        if (!validNames.has("Republican Party")) unresolved.push(slug);
        continue;
      }
      const name = SLUG_TO_NAME[slug];
      if (!name) {
        unresolved.push(`${slug} (no SLUG_TO_NAME entry)`);
        continue;
      }
      // Independent maps to a non-party concept handled at resolve time.
      if (name === "Independent" || name === "Speaker") continue;
      if (!validNames.has(name)) {
        unresolved.push(`${slug} → "${name}" (not in 1991-preset party roster)`);
      }
    }
    expect(
      unresolved,
      `unresolved party slugs in 1991-preset:\n  ${unresolved.join("\n  ")}`
    ).toEqual([]);
  });

  it("2019-default: every party slug in getPresetSeats resolves to a seeded preset-valid party or is whitelisted independent", () => {
    const slugs = slugsInPreset("2019-default");
    const validNames = partyNamesForPreset("2019-default");
    const unresolved: string[] = [];
    for (const slug of slugs) {
      if (INDEPENDENT_SLUGS.has(slug)) continue;
      if (slug === "democrat") {
        if (!validNames.has("Democratic Party")) unresolved.push(slug);
        continue;
      }
      if (slug === "republican") {
        if (!validNames.has("Republican Party")) unresolved.push(slug);
        continue;
      }
      const name = SLUG_TO_NAME[slug];
      if (!name) {
        unresolved.push(`${slug} (no SLUG_TO_NAME entry)`);
        continue;
      }
      if (name === "Independent" || name === "Speaker") continue;
      if (!validNames.has(name)) {
        unresolved.push(`${slug} → "${name}" (not in 2019-preset party roster)`);
      }
    }
    expect(
      unresolved,
      `unresolved party slugs in 2019-preset:\n  ${unresolved.join("\n  ")}`
    ).toEqual([]);
  });

  it("1979-default: every party slug in getPresetSeats resolves to a seeded preset-valid party or is whitelisted independent", () => {
    const slugs = slugsInPreset("1979-default");
    const validNames = partyNamesForPreset("1979-default");
    const unresolved: string[] = [];
    for (const slug of slugs) {
      if (INDEPENDENT_SLUGS.has(slug)) continue;
      const name = SLUG_TO_NAME[slug];
      if (!name) {
        unresolved.push(`${slug} (no SLUG_TO_NAME entry)`);
        continue;
      }
      if (name === "Independent" || name === "Speaker") continue;
      if (!validNames.has(name)) {
        unresolved.push(`${slug} → "${name}" (not in 1979-preset party roster)`);
      }
    }
    expect(
      unresolved,
      `unresolved party slugs in 1979-preset:\n  ${unresolved.join("\n  ")}`
    ).toEqual([]);
  });

  it("1953-default: every party slug in getPresetSeats resolves to a seeded preset-valid party or is whitelisted independent", () => {
    const slugs = slugsInPreset("1953-default");
    const validNames = partyNamesForPreset("1953-default");
    const unresolved: string[] = [];
    for (const slug of slugs) {
      if (INDEPENDENT_SLUGS.has(slug)) continue;
      // US bare-slug exception — same runtime regex fallback as 1991/2019.
      if (slug === "democrat") {
        if (!validNames.has("Democratic Party")) unresolved.push(slug);
        continue;
      }
      if (slug === "republican") {
        if (!validNames.has("Republican Party")) unresolved.push(slug);
        continue;
      }
      const name = SLUG_TO_NAME[slug];
      if (!name) {
        unresolved.push(`${slug} (no SLUG_TO_NAME entry)`);
        continue;
      }
      if (name === "Independent" || name === "Speaker") continue;
      if (!validNames.has(name)) {
        unresolved.push(`${slug} → "${name}" (not in 1953-preset party roster)`);
      }
    }
    expect(
      unresolved,
      `unresolved party slugs in 1953-preset:\n  ${unresolved.join("\n  ")}`
    ).toEqual([]);
  });

  it("2027-default: every party slug resolves cleanly including Ulster Unionists", () => {
    const validNames = partyNamesForPreset("2027-default");
    const unresolved: string[] = [];
    for (const slug of slugsInPreset("2027-default")) {
      if (INDEPENDENT_SLUGS.has(slug)) continue;
      if (slug === "democrat" || slug === "republican") continue; // resolve via the regex fallback
      const name = SLUG_TO_NAME[slug];
      if (!name) {
        unresolved.push(`${slug} (no SLUG_TO_NAME entry)`);
        continue;
      }
      if (name === "Independent" || name === "Speaker") continue;
      if (!validNames.has(name)) unresolved.push(slug);
    }
    expect(unresolved).toEqual([]);
  });

  // 1999, 2007 and 2023 have no authored chamber rosters, so seating them
  // throws rather than lending the 2020 roster.
  it.each(["1999-default", "2007-default", "2023-default"])(
    "%s: has no roster to borrow",
    (preset) => {
      expect(() => slugsInPreset(preset)).toThrow(SeedContractError);
    }
  );

  it("1991-default includes de_spd (regression: missing slug silently folded to independent)", () => {
    expect(SLUG_TO_NAME).toHaveProperty("de_spd");
    expect(SLUG_TO_NAME.de_spd).toBe("Sozialdemokratische Partei Deutschlands");
  });

  it("1991-default includes BR slugs for the 1991-only roster", () => {
    for (const slug of [
      "br_pmdb",
      "br_pfl",
      "br_pdt",
      "br_pds",
      "br_ptb",
      "br_prn",
      "br_psb",
      "br_pcdob",
    ]) {
      expect(SLUG_TO_NAME[slug], `${slug} missing in SLUG_TO_NAME`).toBeTruthy();
    }
  });

  it("1991-default includes IE slugs for the 1991-only roster", () => {
    for (const slug of ["ie_ff", "ie_fg", "ie_labour", "ie_wp", "ie_pd"]) {
      expect(SLUG_TO_NAME[slug], `${slug} missing in SLUG_TO_NAME`).toBeTruthy();
    }
  });

  it("br_other and ie_ind are explicitly whitelisted as independent (avoids fallback warnings)", () => {
    expect(INDEPENDENT_SLUGS.has("br_other")).toBe(true);
    expect(INDEPENDENT_SLUGS.has("ie_ind")).toBe(true);
  });
});

describe("buildOfficeType — president", () => {
  it("maps a president HistoricalSeat to a president office", () => {
    expect(buildOfficeType({ state: "NG", officeType: "president", party: "ng_sdp" })).toEqual({
      type: "president",
    });
  });
  it("maps a vicePresident HistoricalSeat to a vicePresident office", () => {
    expect(
      buildOfficeType({ state: "US", officeType: "vicePresident", party: "republican" })
    ).toEqual({ type: "vicePresident" });
  });
  it("still maps governor/house as before", () => {
    expect(buildOfficeType({ state: "NG", officeType: "governor", party: "ng_sdp" })).toEqual({
      type: "governor",
      state: "NG",
    });
  });
});

describe("1953-default US executive seed", () => {
  it("seeds exactly one Republican US president + one Republican US vice president", () => {
    const seats = getPresetSeats("1953-default");
    const presidents = seats.filter((s) => s.officeType === "president" && s.state === "US");
    const vps = seats.filter((s) => s.officeType === "vicePresident" && s.state === "US");
    // The 1952 landslide winner takes office: a 1953 world must start with a
    // Republican executive, not a vacant/NPP-appointed one. Names are
    // procedurally generated (no authored historical person).
    expect(presidents).toEqual([{ state: "US", officeType: "president", party: "republican" }]);
    expect(vps).toEqual([{ state: "US", officeType: "vicePresident", party: "republican" }]);
  });

  it("1991 and 2019 now seat a Republican executive too", () => {
    // DELIBERATE CHANGE. This used to assert that no preset but 1953 seeded a US
    // executive. "Democracies start vacant" was about LEGISLATURES: seeding an
    // executive does not suppress the election cycle (see US_EXECUTIVE_1953),
    // and leaving it empty meant the presidency sat vacant ~48 turns in 1991 and
    // ~240 turns - about ten real days - in 2019.
    for (const preset of ["1991-default", "2019-default"]) {
      const seats = getPresetSeats(preset);
      expect(
        seats.filter((s) => s.officeType === "president" && s.state === "US"),
        preset
      ).toEqual([{ state: "US", officeType: "president", party: "republican" }]);
      expect(
        seats.filter((s) => s.officeType === "vicePresident" && s.state === "US"),
        preset
      ).toEqual([{ state: "US", officeType: "vicePresident", party: "republican" }]);
    }
  });

  it("1979 still starts with a vacant US executive, because its US party slugs do not resolve", () => {
    // Not an oversight. `democrat` has no SLUG_TO_NAME entry for 1979, so a
    // seeded president would fold to "independent" - a fake independent
    // president being worse than an empty chair.
    const seats = getPresetSeats("1979-default");
    expect(
      seats.filter(
        (s) =>
          s.state === "US" && (s.officeType === "president" || s.officeType === "vicePresident")
      )
    ).toEqual([]);
  });
});

describe("1953-default BR executive seed", () => {
  it("seeds exactly one PTB Brazilian president (generic NPP, no authored name)", () => {
    const seats = getPresetSeats("1953-default");
    const presidents = seats.filter((s) => s.officeType === "president" && s.state === "BR");
    // PTB ticket won the 1950 presidential election; seat is party-only so
    // seedFromSeats invents a fictional name like every other officeholder.
    expect(presidents).toEqual([{ state: "BR", officeType: "president", party: "br_ptb" }]);
    expect(presidents[0]).not.toHaveProperty("name");
  });
});
