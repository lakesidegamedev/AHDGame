import { isCanada } from "@/lib/countries/ca/localGeographyFacts";
import {
  provincialCycle1EndTurn,
  caOpeningProvincialPrimaryFloor,
} from "@/lib/countries/ca/rules/provincialLegislature";
/**
 * Canonical LARP-cycle math for perpetual elections, shared between
 * cron spawn paths, the admin recalibrate flow, and one-shot
 * migrations.
 *
 * Each election type has a canonical end-turn schedule anchored to
 * real-world election years. Post-admin-acceleration the anchor is
 * preserved: the spawner walks forward to the next cycle whose primary
 * and general windows each clear the configured floor (default 24h +
 * 24h).
 *
 * Snap elections shift the clock: commons / shugiin accept a
 * `priorEndTurn` override replacing the bootstrap anchor.
 */
import { brazilPresidentialRules } from "@/lib/countries/br/rules/presidential";
import { usRegionalElectionYearForWorld } from "@/lib/countries/us/rules/regionalElectionCalendar";

import {
  UK_COMMONS_CYCLE_PERIOD_HOURS,
  UK_REGIONAL_COUNCIL_CYCLE_PERIOD_HOURS,
  JP_SANGIIN_CYCLE_PERIOD_HOURS,
} from "@/lib/constants/turnTime";
import { electionDurationsForCountry } from "@/lib/elections/rules/electionDurations";
import {
  COUNTRIES_WITH_CONCURRENT_GENERAL_ELECTIONS,
  type CountryId,
} from "@/lib/constants/countries";
import { modern2027ParliamentAnchor } from "./scheduling/modern2027Parliaments";
import { findSuccessorSchedule } from "./scheduling/successor1991Schedules";
import {
  DEFAULT_CYCLE_ANCHOR_CONTEXT,
  getCycleAnchors,
  type CycleAnchorContext,
} from "./cycleAnchorContext";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";

const DE_BUNDESTAG_CYCLE_PERIOD_HOURS = 192; // 4 game-years
const LANDTAG_CYCLE_PERIOD_HOURS = 240; // 5 game-years (48 turns/year × 5)
/** CN NPC Delegate cycle: 5-year terms, matching real-world NPC cadence. */
const CN_NPC_DELEGATE_CYCLE_PERIOD_HOURS = 240; // 5 game-years (48 turns/year × 5)
/** BR Câmara dos Deputados cycle: 4-year terms. */
const BR_CHAMBER_CYCLE_PERIOD_HOURS = 192;
/**
 * BR Federal Senate cycle: every 4 years (192 turns), same cadence as the
 * Camara. SIMPLIFICATION: the real Senate is staggered (8-year terms,
 * alternating 1/3 then 2/3 renewal each 4 years, per
 * `upperElectionSystem.staggeredClasses: 2`). Per-seat class data lives at
 * the seed layer, out of scope here. This models a full-chamber re-election
 * every 4 years, matching the FR Senat / TR Senato / IT Senato approach.
 */
const BR_SENATE_CYCLE_PERIOD_HOURS = 192;
/** IE Dáil cycle: 5-year maximum, generally ~4 years. Modeled as 4 (192). */
const IE_DAIL_CYCLE_PERIOD_HOURS = 192;
/** IE Uachtarán cycle: 7-year direct nationwide election (constitutional term). */
const IE_UACHTARAN_CYCLE_PERIOD_HOURS = 336;
/** IE Local Council cycle: 5-year synchronized with EP elections. */
const IE_LOCAL_COUNCIL_CYCLE_PERIOD_HOURS = 240;
/** SCO Holyrood / WAL Senedd cycle: 5-year AMS term (48 turns/year × 5). */
const DEVOLVED_CHAMBER_CYCLE_PERIOD_HOURS = 240;
/**
 * TR Senate of the Republic (Cumhuriyet Senatosu) cycle: 6-year term (288
 * turns), matching `upperElectionSystem.termYears: 6`. SIMPLIFICATION: real
 * chamber renewed one-third every 2 years; modeled as full-chamber re-election.
 */
const TR_SENATE_CYCLE_PERIOD_HOURS = 288;
/** IT Senato della Repubblica cycle: 5-year term, same cadence as itCamera. */
const IT_SENATO_CYCLE_PERIOD_HOURS = 240;

/**
 * Beta-country (NPP-only) parliamentary lower chambers — FR/IT/ES/SE/TR
 *. One table instead of five switch cases: each electionType
 * maps to its preset anchor field + fixed cycle period. A `null` anchor
 * era-gates the cycle OFF for that preset (ES 1953: Franco dictatorship —
 * no elections spawn, the country stays static by design).
 */
/** Successor-nation chambers: anchor and cycle length, in turns. */
const SUCCESSOR_CHAMBER_CYCLES: Record<
  | "holyrood"
  | "senedd"
  | "qcAssembly"
  | "abAssembly"
  | "rtxAssembly"
  | "rcaAssembly"
  | "nenAssembly",
  {
    anchor:
      | "scoHolyrood"
      | "walSenedd"
      | "qcAssembly"
      | "abAssembly"
      | "rtxAssembly"
      | "rcaAssembly"
      | "nenAssembly";
    periodHours: number;
  }
> = {
  holyrood: { anchor: "scoHolyrood", periodHours: DEVOLVED_CHAMBER_CYCLE_PERIOD_HOURS },
  senedd: { anchor: "walSenedd", periodHours: DEVOLVED_CHAMBER_CYCLE_PERIOD_HOURS },
  qcAssembly: { anchor: "qcAssembly", periodHours: 192 },
  abAssembly: { anchor: "abAssembly", periodHours: 192 },
  rtxAssembly: { anchor: "rtxAssembly", periodHours: 192 },
  rcaAssembly: { anchor: "rcaAssembly", periodHours: 192 },
  nenAssembly: { anchor: "nenAssembly", periodHours: 192 },
};

const BETA_PARLIAMENT_CYCLES: Record<
  string,
  {
    anchor:
      | "frAssembly"
      | "itCamera"
      | "esCongreso"
      | "seRiksdag"
      | "trMeclis"
      | "grVouli"
      | "atNationalrat"
      | "fiEduskunta"
      | "frSenat"
      | "ruSupremeSoviet"
      | "ruRepublicSoviet"
      | "ddVolkskammer"
      | "csFederalAssembly"
      | "ruUnionCongress"
      | "ruDuma"
      | "ukrRada"
      | "caCommons"
      | "mxDeputies"
      | "mxSenate"
      | "zaNationalAssembly"
      | "arDeputies"
      | "arSenate"
      | "inLokSabha"
      | "inRajyaSabha"
      | "auHouse"
      | "auSenate"
      | "krNationalAssembly"
      | "twLegislativeYuan"
      | "saMajlisAlShura"
      | "irMajlis";
    periodHours: number;
  }
> = {
  // FR Assemblée nationale: 5-year cycle (240 turns).
  assembleeNationale: { anchor: "frAssembly", periodHours: 240 },
  // IT Camera dei Deputati: 5-year cycle (240 turns).
  cameraDeputati: { anchor: "itCamera", periodHours: 240 },
  // ES Congreso de los Diputados: 4-year cycle (192 turns); era-gated.
  congresoDiputados: { anchor: "esCongreso", periodHours: 192 },
  // SE Riksdag: 4-year cycle (192 turns; real cadence 3y 1970-1994, modeled as 4).
  riksdag: { anchor: "seRiksdag", periodHours: 192 },
  // CA House of Commons: fixed four-year term (192 turns); era-gated by a null anchor.
  caCommons: { anchor: "caCommons", periodHours: 192 },
  // TR Grand National Assembly: 4-year cycle (192 turns).
  milletMeclisi: { anchor: "trMeclis", periodHours: 192 },
  // GR Vouli ton Ellinon: 4-year cycle (192 turns).
  vouli: { anchor: "grVouli", periodHours: 192 },
  // AT Nationalrat: 4-year cycle (192 turns).
  nationalrat: { anchor: "atNationalrat", periodHours: 192 },
  // FI Eduskunta: 4-year cycle (192 turns).
  eduskunta: { anchor: "fiEduskunta", periodHours: 192 },
  // FR Sénat: 9-year full-chamber cycle (432 turns) — SIMPLIFICATION: the real
  // Sénat renews by series every 3 years, not the whole chamber every 9; see
  // `frSenat` in cycleAnchorContext.ts for the full explanation.
  senat: { anchor: "frSenat", periodHours: 432 },
  // ES Senado: rides the SAME anchor as congresoDiputados — Spain's Congress
  // and Senate have always been elected concurrently (one general election
  // day), so this is accurate, not a simplification. Era-gated OFF (null)
  // exactly when congresoDiputados is (1953 Franco).
  senado: { anchor: "esCongreso", periodHours: 192 },
  // NOTE: IT "senato" and TR "senato" share this literal electionType string
  // (a naming collision in countries.ts) and need DIFFERENT anchors/periods,
  // so "senato" is handled by its own countryId-aware switch case below.
  // RU Supreme Soviet: BOTH chambers ride one anchor (elected the same day);
  // 4-year cycle (192 turns). This row, not config termYears, drives the
  // 1954 -> 1958 -> 1962 schedule. Null anchor era-gates RU OFF outside
  // Cold-War presets.
  supremeSovietDeputy: { anchor: "ruSupremeSoviet", periodHours: 192 },
  nationalitiesDeputy: { anchor: "ruSupremeSoviet", periodHours: 192 },
  // RU republic Supreme Soviets — 4-year cycle, own anchor (1955 / 1980).
  republicSupremeSoviet: { anchor: "ruRepublicSoviet", periodHours: 192 },
  // Soviet Congress of People's Deputies (1991 start). Five-year term from the
  // 1989 election (240 turns). Null anchor outside the 1991 preset.
  unionCongressDeputy: { anchor: "ruUnionCongress", periodHours: 240 },
  // Russian State Duma (2027 start). Five-year term (240 turns). Null anchor elsewhere.
  dumaDeputy: { anchor: "ruDuma", periodHours: 240 },
  radaDeputy: { anchor: "ukrRada", periodHours: 240 },
  mxDeputies: { anchor: "mxDeputies", periodHours: 144 },
  mxSenate: { anchor: "mxSenate", periodHours: 288 },
  zaNationalAssembly: { anchor: "zaNationalAssembly", periodHours: 240 },
  arDeputies: { anchor: "arDeputies", periodHours: 192 },
  arSenate: { anchor: "arSenate", periodHours: 288 },
  lokSabha: { anchor: "inLokSabha", periodHours: 240 },
  rajyaSabha: { anchor: "inRajyaSabha", periodHours: 288 },
  auHouse: { anchor: "auHouse", periodHours: 144 },
  auSenate: { anchor: "auSenate", periodHours: 288 },
  krNationalAssembly: { anchor: "krNationalAssembly", periodHours: 192 },
  legislativeYuan: { anchor: "twLegislativeYuan", periodHours: 192 },
  majlisAlShura: { anchor: "saMajlisAlShura", periodHours: 192 },
  irMajlis: { anchor: "irMajlis", periodHours: 192 },
  // DD Volkskammer — single-list National Front. 4-year cycle (192 turns), the
  // GDR's early-era cadence (1950 → 1954 → 1958); matches the RU sibling's period
  // and — per the D3 note above — this row, not config termYears, drives the
  // schedule. Null anchor era-gates DD OFF outside the divided-Germany presets.
  volkskammerDeputy: { anchor: "ddVolkskammer", periodHours: 192 },
  // DD Land assemblies — ride the Volkskammer cycle (Land First Secretaries
  // already do; historically Bezirks-/Landtage tracked the chamber). Key is
  // distinct from DE `landtag` so Sainte-Laguë never claims these races.
  landAssembly: { anchor: "ddVolkskammer", periodHours: 192 },
  // Eastern bloc Tier-1 unicameral assemblies — ride the DD Volkskammer LARP
  // anchor (Cold-War 4/5-year cadence) until dedicated eastern-bloc anchors
  // land. Era-gated OFF outside 1953/1979 via null ddVolkskammer.
  sejm: { anchor: "ddVolkskammer", periodHours: 192 },
  chamberOfThePeople: { anchor: "ddVolkskammer", periodHours: 240 },
  chamberOfNations: { anchor: "csFederalAssembly", periodHours: 96 },
  nationalAssembly: { anchor: "ddVolkskammer", periodHours: 240 },
  grandNationalAssembly: { anchor: "ddVolkskammer", periodHours: 240 },
  federalAssembly: { anchor: "ddVolkskammer", periodHours: 192 },
  // Union-republic Supreme Soviets (UKR/BLR/BAL). These ride `ruRepublicSoviet`
  // rather than the satellites' `ddVolkskammer` anchor, and that is a fact about
  // the world, not a shortcut: republic Supreme Soviets were elected on the
  // all-Union republic cycle, one year offset from the USSR Supreme Soviet -
  // 1947, 1951, 1955, 1959 - so the next election after a 1953 start is 1955 and
  // after a 1979 start is 1980, which is exactly what that anchor already
  // encodes for RU's own republics. 4-year cycle (192 turns). Null anchor
  // era-gates all three OFF outside the Cold-War presets.
  supremeSoviet: { anchor: "ruRepublicSoviet", periodHours: 192 },
};

/**
 * Senate class cycle-1 anchors for the default (2019-default) preset.
 * Preserved as an export for back-compat with admin tooling and tests.
 * Runtime code that needs preset-aware anchors should call
 * `getCycleAnchors(ctx)` from `./cycleAnchorContext` directly.
 */
const defaultAnchors = getCycleAnchors(DEFAULT_CYCLE_ANCHOR_CONTEXT);
export const SENATE_CYCLE1_END_TURN: Record<1 | 2 | 3, number> = {
  1: defaultAnchors.senateClass1,
  2: defaultAnchors.senateClass2,
  3: defaultAnchors.senateClass3,
};

/**
 * Founding (cycle-0) campaign window, shared by EVERY race during a
 * pre-iteration reset: a 24-turn primary + 24-turn general (1 turn = 1 hour),
 * so the whole founding phase resolves in ~48 turns regardless of each body's
 * real multi-year term. Kept small on purpose — the founding is a synchronized
 * standing-up of the world, not a full-length campaign.
 */
export const FOUNDING_PRIMARY_HOURS = 24;
export const FOUNDING_GENERAL_HOURS = 24;

export interface CanonicalCycleParams {
  electionType: string;
  state?: string;
  /** 1-indexed cycle number. */
  cycle: number;
  /** US Senate class. */
  senateClass?: 1 | 2 | 3 | null;
  /** JP Sangiin class. */
  chamberClass?: 1 | 2 | null;
  /**
   * Turn at which a prior snap or regular election of this race resolved.
   * Used by commons / shugiin to shift the LARP anchor
   * forward after a snap election. Ignored by other types.
   */
  priorEndTurn?: number | null;
  /**
   * Override for cycle-1 end turn — used by per-state staggered elections
   * (e.g. DE Landtag, where each Bundesland has its own real-world election
   * year). When set, replaces the default cycle1End anchor for the
   * corresponding electionType case. Ignored by types that don't consume it.
   */
  customCycle1EndTurn?: number;
  /**
   * Per-game cycle-anchor context (preset + starting year). When omitted,
   * defaults to the 2019-default preset for backward compatibility with
   * tests and any caller that hasn't been threaded yet. Runtime callers
   * (cron spawners, recalibrate route) should build this from `GameState`
   * via `cycleAnchorContextFromGameState`.
   */
  ctx?: CycleAnchorContext;
  /**
   * Owning country. Enables the concurrent-general timing branch for countries
   * in `COUNTRIES_WITH_CONCURRENT_GENERAL_ELECTIONS` (NG). Omitted → every other
   * country keeps its existing per-type schedule.
   */
  countryId?: CountryId;
}

export interface CanonicalCycleTurns {
  startTurn: number;
  primaryEndTurn: number;
  endTurn: number;
}

/**
 * Compute canonical LARP turns for a given election type + cycle. Returns
 * null for election types without a canonical schedule (snap_*, unknown).
 */
export function canonicalTurnsForCycle(params: CanonicalCycleParams): CanonicalCycleTurns | null {
  const {
    electionType,
    cycle,
    senateClass,
    chamberClass,
    priorEndTurn,
    customCycle1EndTurn,
    countryId,
    ctx = DEFAULT_CYCLE_ANCHOR_CONTEXT,
  } = params;
  const dur = electionDurationsForCountry(electionType, countryId);
  if (!dur) return null;
  const anchors = getCycleAnchors(ctx);
  const regionalYear =
    countryId && params.state
      ? usRegionalElectionYearForWorld(params.state, electionType, cycle, countryId, ctx.preset)
      : undefined;
  if (regionalYear !== undefined) {
    const endTurn = (regionalYear - ctx.startingYear + 1) * 48 + (ctx.preIterationTurns ?? 0);
    return {
      endTurn,
      primaryEndTurn: endTurn - dur.generalDurationHours,
      startTurn: cycle === 1 ? 1 : Math.max(1, endTurn - dur.durationHours),
    };
  }
  // The same chambers sit in the 2027 start on plain four-year terms.
  if (ctx.preset === "2027-default") {
    const anchorKey = modern2027ParliamentAnchor(countryId, electionType);
    if (anchorKey) {
      const first = anchors[anchorKey];
      if (first == null) return null;
      const endTurn = priorEndTurn != null ? priorEndTurn + 192 : first + (cycle - 1) * 192;
      return {
        endTurn,
        primaryEndTurn: endTurn - dur.generalDurationHours,
        startTurn: cycle === 1 ? 1 : endTurn - dur.durationHours,
      };
    }
  }
  // The 1991 successor parliaments have their own post-1990 election dates.
  const successor = findSuccessorSchedule(countryId, electionType);
  if (successor) {
    if (ctx.preset !== "1991-default") {
      if (successor.absentOutside1991?.includes(electionType)) return null;
    } else {
      const first = successor.firstEndTurn(
        {
          startingYear: ctx.startingYear,
          preIterationTurns: ctx.preIterationTurns ?? 0,
          anchors,
          customCycle1EndTurn,
        },
        electionType
      );
      if (first == null) return null;
      const endTurn = successor.endTurnForCycle(first, cycle, electionType);
      return {
        endTurn,
        primaryEndTurn: endTurn - dur.generalDurationHours,
        startTurn: cycle === 1 ? 1 : endTurn - dur.durationHours,
      };
    }
  }

  // Concurrent-general countries (NG): President + NASS + Governors share ONE
  // 4-year (192-turn) cycle anchored to `ngGeneral`, dropping the US senate-class
  // stagger and governor mid-term offset so all four resolve in the same window.
  const CONCURRENT_GENERAL_TYPES = new Set([
    "president",
    "house",
    "senate",
    "governor",
    "stateSenate",
    "regionalCouncil",
  ]);
  if (
    countryId != null &&
    COUNTRIES_WITH_CONCURRENT_GENERAL_ELECTIONS.has(countryId) &&
    CONCURRENT_GENERAL_TYPES.has(electionType)
  ) {
    const CONCURRENT_GENERAL_CYCLE_TURNS = 192;
    const endTurn =
      cycle === 1
        ? anchors.ngGeneral
        : anchors.ngGeneral + (cycle - 1) * CONCURRENT_GENERAL_CYCLE_TURNS;
    return {
      endTurn,
      primaryEndTurn: endTurn - dur.generalDurationHours,
      startTurn: cycle === 1 ? 1 : endTurn - dur.durationHours,
    };
  }

  // Anchor+period table families (FR/IT/ES/SE/TR beta parliaments + the RU
  // delegate chambers): shared math, snap shift via `priorEndTurn` like
  // commons/shugiin.
  const betaParl = BETA_PARLIAMENT_CYCLES[electionType];
  if (betaParl) {
    const anchor = anchors[betaParl.anchor];
    if (anchor == null) return null; // era-gated OFF (ES 1953; RU outside Cold-War presets)
    const endTurn =
      priorEndTurn != null
        ? priorEndTurn + betaParl.periodHours
        : cycle === 1
          ? anchor
          : anchor + (cycle - 1) * betaParl.periodHours;
    return {
      endTurn,
      primaryEndTurn: endTurn - dur.generalDurationHours,
      startTurn: cycle === 1 ? 1 : endTurn - dur.durationHours,
    };
  }

  switch (electionType) {
    case "house": {
      const endTurn = cycle === 1 ? anchors.house : anchors.house + (cycle - 1) * dur.durationHours;
      return {
        endTurn,
        primaryEndTurn: endTurn - dur.generalDurationHours,
        startTurn: cycle === 1 ? 1 : endTurn - dur.durationHours,
      };
    }
    case "governor":
    case "stateSenate": {
      // The aggregate BR governor roster is authored only for 1991 and the
      // modern presets. Earlier BR worlds did not run this regional election.
      if (
        electionType === "governor" &&
        countryHasFeature("brElections", countryId) &&
        (ctx.preset === "1953-default" || ctx.preset === "1979-default")
      ) {
        return null;
      }
      // D10: RU First Secretaries ride the republic-soviet cycle, and DD Land
      // First Secretaries ride the Volkskammer cycle (Bezirk/Land elections
      // were held with the chamber's) — anchor overrides only (the 192-turn
      // period already comes from dur.durationHours). Null anchors era-gate
      // both OFF outside the Cold-War presets. Brazil's modeled macroregion
      // governors ride its general election; other countries keep the shared
      // governorStateSenate anchor.
      // UKR/BLR/BAL oblast/republic first secretaries ride the republic-soviet
      // cycle for the same reason RU's do: the regional soviets were elected on
      // the republic cycle, not on a separate schedule of their own.
      const govAnchor =
        electionType === "governor" && customCycle1EndTurn !== undefined
          ? customCycle1EndTurn
          : electionType === "governor" && countryHasFeature("brElections", countryId)
            ? anchors.brChamber
            : countryHasFeature("ruElections", countryId) ||
                countryHasFeature("ukrElections", countryId) ||
                countryHasFeature("blrElections", countryId) ||
                countryHasFeature("balElections", countryId)
              ? anchors.ruRepublicSoviet
              : countryHasFeature("ddElections", countryId)
                ? anchors.ddVolkskammer
                : anchors.governorStateSenate;
      if (govAnchor == null) return null;
      const endTurn = cycle === 1 ? govAnchor : govAnchor + (cycle - 1) * dur.durationHours;
      return {
        endTurn,
        primaryEndTurn: endTurn - dur.generalDurationHours,
        startTurn: cycle === 1 ? 1 : endTurn - dur.durationHours,
      };
    }
    case "senate": {
      // BR Federal Senate shares the literal "senate" officeType/electionType
      // string with the US Senate (a countries.ts config collision, same
      // class of issue as the IT/TR "senato" one below) but needs a
      // completely different anchor/period, so it gets its own countryId-aware
      // branch instead of the `senateClass`-keyed US math. See
      // BR_SENATE_CYCLE_PERIOD_HOURS for the staggering simplification note.
      if (countryHasFeature("brElections", countryId)) {
        const endTurn =
          cycle === 1
            ? anchors.brSenate
            : anchors.brSenate + (cycle - 1) * BR_SENATE_CYCLE_PERIOD_HOURS;
        return {
          endTurn,
          primaryEndTurn: endTurn - dur.generalDurationHours,
          startTurn: cycle === 1 ? 1 : endTurn - dur.durationHours,
        };
      }
      const klass = senateClass ?? 2;
      const cycle1End =
        klass === 1
          ? anchors.senateClass1
          : klass === 2
            ? anchors.senateClass2
            : anchors.senateClass3;
      const endTurn = cycle === 1 ? cycle1End : cycle1End + (cycle - 1) * dur.durationHours;
      return {
        endTurn,
        primaryEndTurn: endTurn - dur.generalDurationHours,
        startTurn: cycle === 1 ? 1 : endTurn - dur.durationHours,
      };
    }
    case "president": {
      if (countryHasFeature("ruElections", countryId)) {
        if (anchors.ruPresident == null) return null;
        const RU_PRESIDENT_CYCLE_TURNS = 288;
        const endTurn =
          cycle === 1
            ? anchors.ruPresident
            : anchors.ruPresident + (cycle - 1) * RU_PRESIDENT_CYCLE_TURNS;
        return {
          endTurn,
          primaryEndTurn: endTurn - dur.generalDurationHours,
          startTurn: cycle === 1 ? 1 : endTurn - dur.durationHours,
        };
      }
      if (countryHasFeature("trElections", countryId)) {
        if (anchors.trPresident == null) return null;
        const TR_PRESIDENT_CYCLE_TURNS = 240;
        const endTurn =
          cycle === 1
            ? anchors.trPresident
            : anchors.trPresident + (cycle - 1) * TR_PRESIDENT_CYCLE_TURNS;
        return {
          endTurn,
          primaryEndTurn: endTurn - dur.generalDurationHours,
          startTurn: cycle === 1 ? 1 : endTurn - dur.durationHours,
        };
      }
      if (countryHasFeature("frElections", countryId)) {
        if (anchors.frPresident == null) return null;
        const FR_PRESIDENT_CYCLE_TURNS = 240;
        const endTurn =
          cycle === 1
            ? anchors.frPresident
            : anchors.frPresident + (cycle - 1) * FR_PRESIDENT_CYCLE_TURNS;
        return {
          endTurn,
          primaryEndTurn: endTurn - dur.generalDurationHours,
          startTurn: cycle === 1 ? 1 : endTurn - dur.durationHours,
        };
      }
      if (countryHasFeature("plElections", countryId)) {
        if (anchors.plPresident == null) return null;
        const PL_PRESIDENT_CYCLE_TURNS = 240;
        const endTurn =
          cycle === 1
            ? anchors.plPresident
            : anchors.plPresident + (cycle - 1) * PL_PRESIDENT_CYCLE_TURNS;
        return {
          endTurn,
          primaryEndTurn: endTurn - dur.generalDurationHours,
          startTurn: cycle === 1 ? 1 : endTurn - dur.durationHours,
        };
      }
      if (countryHasFeature("roElections", countryId)) {
        if (anchors.roPresident == null) return null;
        const RO_PRESIDENT_CYCLE_TURNS = 240;
        const endTurn =
          cycle === 1
            ? anchors.roPresident
            : anchors.roPresident + (cycle - 1) * RO_PRESIDENT_CYCLE_TURNS;
        return {
          endTurn,
          primaryEndTurn: endTurn - dur.generalDurationHours,
          startTurn: cycle === 1 ? 1 : endTurn - dur.durationHours,
        };
      }
      if (countryHasFeature("ukrElections", countryId)) {
        if (anchors.ukrPresident == null) return null;
        const UKR_PRESIDENT_CYCLE_TURNS = 240;
        const endTurn =
          cycle === 1
            ? anchors.ukrPresident
            : anchors.ukrPresident + (cycle - 1) * UKR_PRESIDENT_CYCLE_TURNS;
        return {
          endTurn,
          primaryEndTurn: endTurn - dur.generalDurationHours,
          startTurn: cycle === 1 ? 1 : endTurn - dur.durationHours,
        };
      }
      if (countryHasFeature("mxElections", countryId)) {
        if (anchors.mxPresident == null) return null;
        const MX_PRESIDENT_CYCLE_TURNS = 288;
        const endTurn =
          cycle === 1
            ? anchors.mxPresident
            : anchors.mxPresident + (cycle - 1) * MX_PRESIDENT_CYCLE_TURNS;
        return {
          endTurn,
          primaryEndTurn: endTurn - dur.generalDurationHours,
          startTurn: cycle === 1 ? 1 : endTurn - dur.durationHours,
        };
      }
      if (countryHasFeature("arElections", countryId)) {
        if (anchors.arPresident == null) return null;
        const AR_PRESIDENT_CYCLE_TURNS = 192;
        const endTurn =
          cycle === 1
            ? anchors.arPresident
            : anchors.arPresident + (cycle - 1) * AR_PRESIDENT_CYCLE_TURNS;
        return {
          endTurn,
          primaryEndTurn: endTurn - dur.generalDurationHours,
          startTurn: cycle === 1 ? 1 : endTurn - dur.durationHours,
        };
      }
      if (countryHasFeature("krElections", countryId)) {
        if (anchors.krPresident == null) return null;
        const KR_PRESIDENT_CYCLE_TURNS = 240;
        const endTurn =
          cycle === 1
            ? anchors.krPresident
            : anchors.krPresident + (cycle - 1) * KR_PRESIDENT_CYCLE_TURNS;
        return {
          endTurn,
          primaryEndTurn: endTurn - dur.generalDurationHours,
          startTurn: cycle === 1 ? 1 : endTurn - dur.durationHours,
        };
      }
      if (countryHasFeature("twElections", countryId)) {
        if (anchors.twPresident == null) return null;
        const TW_PRESIDENT_CYCLE_TURNS = 192;
        const endTurn =
          cycle === 1
            ? anchors.twPresident
            : anchors.twPresident + (cycle - 1) * TW_PRESIDENT_CYCLE_TURNS;
        return {
          endTurn,
          primaryEndTurn: endTurn - dur.generalDurationHours,
          startTurn: cycle === 1 ? 1 : endTurn - dur.durationHours,
        };
      }
      if (countryHasFeature("irElections", countryId)) {
        if (anchors.irPresident == null) return null;
        const IR_PRESIDENT_CYCLE_TURNS = 192;
        const endTurn =
          cycle === 1
            ? anchors.irPresident
            : anchors.irPresident + (cycle - 1) * IR_PRESIDENT_CYCLE_TURNS;
        return {
          endTurn,
          primaryEndTurn: endTurn - dur.generalDurationHours,
          startTurn: cycle === 1 ? 1 : endTurn - dur.durationHours,
        };
      }
      // Presidential cycle = 192 turns (4 game-years), not dur.durationHours
      // (which is also 192 but this keeps the semantic explicit if anyone
      // retunes president durations).
      const brRules = countryHasFeature("brElections", countryId)
        ? brazilPresidentialRules(ctx.preset)
        : null;
      const PRESIDENT_CYCLE_TURNS = brRules?.termTurns ?? 192;
      const anchor = brRules
        ? (brRules.firstYear - ctx.startingYear + 1) * 48 + (ctx.preIterationTurns ?? 0)
        : anchors.president;
      const endTurn = cycle === 1 ? anchor : anchor + (cycle - 1) * PRESIDENT_CYCLE_TURNS;
      // A short opening calendar must retain enough time for candidates to file.
      const generalHours =
        countryHasFeature("usElections", countryId) &&
        cycle === 1 &&
        endTurn - Math.max(1, (ctx.preIterationTurns ?? 0) + 1) < 72
          ? 24
          : dur.generalDurationHours;
      return {
        endTurn,
        primaryEndTurn: endTurn - generalHours,
        startTurn: cycle === 1 ? 1 : endTurn - dur.durationHours,
      };
    }
    case "commons": {
      // An existing parliamentary term supplies the anchor for its successor.
      const endTurn =
        priorEndTurn != null
          ? priorEndTurn + UK_COMMONS_CYCLE_PERIOD_HOURS
          : cycle === 1
            ? anchors.ukCommons
            : anchors.ukCommons + (cycle - 1) * UK_COMMONS_CYCLE_PERIOD_HOURS;
      return {
        endTurn,
        primaryEndTurn: endTurn - dur.generalDurationHours,
        startTurn: cycle === 1 ? 1 : endTurn - dur.durationHours,
      };
    }
    case "regionalCouncil": {
      // UK Regional Council: five annual cohorts, each retaining a five-year
      // term. The caller supplies that region's cycle-1 anchor. Callers for
      // countries without UK cohorts retain the legacy Commons-aligned anchor.
      const cycle1End = customCycle1EndTurn ?? anchors.ukCommons;
      const endTurn = cycle1End + (cycle - 1) * UK_REGIONAL_COUNCIL_CYCLE_PERIOD_HOURS;
      return {
        endTurn,
        primaryEndTurn: endTurn - dur.generalDurationHours,
        startTurn: cycle === 1 ? 1 : endTurn - dur.durationHours,
      };
    }
    case "holyrood":
    case "senedd":
    case "qcAssembly":
    case "abAssembly":
    case "rtxAssembly":
    case "rcaAssembly":
    case "nenAssembly": {
      // Successor-nation chambers exist only after independence and take a
      // fixed cycle from the nearest canonical election year; the spawner walks
      // forward to the next cycle after the secession turn. A snap shifts the
      // anchor like commons (`priorEndTurn + period`).
      const cycleSpec = SUCCESSOR_CHAMBER_CYCLES[electionType];
      const anchor = anchors[cycleSpec.anchor];
      let endTurn: number;
      if (priorEndTurn != null) endTurn = priorEndTurn + cycleSpec.periodHours;
      else if (anchor == null) return null;
      else endTurn = anchor + (cycle - 1) * cycleSpec.periodHours;
      return {
        endTurn,
        primaryEndTurn: endTurn - dur.generalDurationHours,
        // No game-start bootstrap: cycle 1 is a normal fixed-length window
        // ending at the anchor, so a standup race reads as upcoming, not stale.
        startTurn: endTurn - dur.durationHours,
      };
    }
    case "shugiin": {
      // JP Shugiin: 4-year cycle (192 turns). Snap shifts: `priorEndTurn + 192`.
      const endTurn =
        priorEndTurn != null
          ? priorEndTurn + dur.durationHours
          : cycle === 1
            ? anchors.jpShugiin
            : anchors.jpShugiin + (cycle - 1) * dur.durationHours;
      return {
        endTurn,
        primaryEndTurn: endTurn - dur.generalDurationHours,
        startTurn: cycle === 1 ? 1 : endTurn - dur.durationHours,
      };
    }
    case "sangiin": {
      // JP Sangiin: 6-year term per class (288 turns). Half-elections every
      // 3 years — class stagger of 144 turns is NOT the cycle period.
      const klass = chamberClass ?? 1;
      const cycle1End = klass === 1 ? anchors.jpSangiinClass1 : anchors.jpSangiinClass2;
      const endTurn =
        cycle === 1 ? cycle1End : cycle1End + (cycle - 1) * JP_SANGIIN_CYCLE_PERIOD_HOURS;
      return {
        endTurn,
        primaryEndTurn: endTurn - dur.generalDurationHours,
        startTurn: cycle === 1 ? 1 : endTurn - dur.durationHours,
      };
    }
    case "bundestag": {
      // DE Bundestag: 4-year cycle (192 turns). Snap shifts: `priorEndTurn + 192`.
      const endTurn =
        priorEndTurn != null
          ? priorEndTurn + DE_BUNDESTAG_CYCLE_PERIOD_HOURS
          : cycle === 1
            ? anchors.deBundestag
            : anchors.deBundestag + (cycle - 1) * DE_BUNDESTAG_CYCLE_PERIOD_HOURS;
      return {
        endTurn,
        primaryEndTurn: endTurn - dur.generalDurationHours,
        startTurn: cycle === 1 ? 1 : endTurn - dur.durationHours,
      };
    }
    case "landtag": {
      // DE Landtag: 5-year cycle (240 turns), staggered per Land via customCycle1EndTurn.
      // Caller supplies the per-Land cycle1 anchor from
      // `getLandtagCycle1EndTurn(landId, ctx.preset)`. The fallback is the
      // preset's deLandtag anchor (turn-converted), not a hardcoded 240.
      const cycle1End = customCycle1EndTurn ?? anchors.deLandtag;
      const endTurn =
        priorEndTurn != null
          ? priorEndTurn + LANDTAG_CYCLE_PERIOD_HOURS
          : cycle === 1
            ? cycle1End
            : cycle1End + (cycle - 1) * LANDTAG_CYCLE_PERIOD_HOURS;
      return {
        endTurn,
        primaryEndTurn: endTurn - dur.generalDurationHours,
        startTurn: cycle === 1 ? 1 : endTurn - dur.durationHours,
      };
    }
    case "provincialLegislature": {
      // CA provincial legislatures: four-year fixed-date terms (192 turns),
      // staggered per province via customCycle1EndTurn. The Commons anchor
      // only gates the chamber to eras where Canada exists.
      if (anchors.caCommons == null) return null;
      const cycle1End =
        customCycle1EndTurn ??
        (isCanada(countryId ?? "") && params.state
          ? provincialCycle1EndTurn(params.state, ctx)
          : undefined) ??
        anchors.caCommons;
      const endTurn = cycle1End + (cycle - 1) * 192;
      return {
        endTurn,
        primaryEndTurn: endTurn - dur.generalDurationHours,
        startTurn: cycle === 1 ? 1 : endTurn - dur.durationHours,
      };
    }
    case "npcDelegate":
    case "peoplesCongress": {
      // CN NPC Delegate + Provincial People's Congress: shared 5-year
      // cycle (240 turns), anchored to the preset's CN cycle-1 end-turn
      // so national and provincial elections fire on the same turn
      // (matches real-world March quinquennial cadence). 14th NPC →
      // 2023 for 2019-default; 8th NPC → 1993 for 1991-default.
      const endTurn =
        cycle === 1
          ? anchors.cnNpcDelegate
          : anchors.cnNpcDelegate + (cycle - 1) * CN_NPC_DELEGATE_CYCLE_PERIOD_HOURS;
      return {
        endTurn,
        primaryEndTurn: endTurn - dur.generalDurationHours,
        startTurn: cycle === 1 ? 1 : endTurn - dur.durationHours,
      };
    }
    case "chamber": {
      // BR Câmara dos Deputados: 4-year cycle (192 turns).
      const endTurn =
        priorEndTurn != null
          ? priorEndTurn + BR_CHAMBER_CYCLE_PERIOD_HOURS
          : cycle === 1
            ? anchors.brChamber
            : anchors.brChamber + (cycle - 1) * BR_CHAMBER_CYCLE_PERIOD_HOURS;
      return {
        endTurn,
        primaryEndTurn: endTurn - dur.generalDurationHours,
        startTurn: cycle === 1 ? 1 : endTurn - dur.durationHours,
      };
    }
    case "dail": {
      // IE Dáil Éireann: variable 4-5 year cycle. Modeled as 4 (192).
      const endTurn =
        priorEndTurn != null
          ? priorEndTurn + IE_DAIL_CYCLE_PERIOD_HOURS
          : cycle === 1
            ? anchors.ieDail
            : anchors.ieDail + (cycle - 1) * IE_DAIL_CYCLE_PERIOD_HOURS;
      return {
        endTurn,
        primaryEndTurn: endTurn - dur.generalDurationHours,
        startTurn: cycle === 1 ? 1 : endTurn - dur.durationHours,
      };
    }
    case "uachtaran": {
      // IE Uachtarán na hÉireann: 7-year direct nationwide cycle.
      const endTurn =
        cycle === 1
          ? anchors.ieUachtaran
          : anchors.ieUachtaran + (cycle - 1) * IE_UACHTARAN_CYCLE_PERIOD_HOURS;
      return {
        endTurn,
        primaryEndTurn: endTurn - dur.generalDurationHours,
        startTurn: cycle === 1 ? 1 : endTurn - dur.durationHours,
      };
    }
    case "localCouncil": {
      // IE local councils: 5-year synchronized cycle. All 8 regions vote
      // together (real Irish local elections held alongside European
      // Parliament elections every 5 years — 2019, 2024, 2029, …).
      const endTurn =
        cycle === 1
          ? anchors.ieLocalCouncil
          : anchors.ieLocalCouncil + (cycle - 1) * IE_LOCAL_COUNCIL_CYCLE_PERIOD_HOURS;
      return {
        endTurn,
        primaryEndTurn: endTurn - dur.generalDurationHours,
        startTurn: cycle === 1 ? 1 : endTurn - dur.durationHours,
      };
    }
    case "senato": {
      // IT Senato and TR Senato share this literal electionType string (a
      // pre-existing countries.ts config debt — TR's upper chamber `key`
      // really should be a distinct value like "cumhuriyetSenatosu"; not
      // renamed here to stay scoped to the election-vacancy fix). They
      // need different anchors/periods, so this case branches on `countryId`
      // instead of going through the single-anchor BETA_PARLIAMENT_CYCLES
      // table used by every other type here.
      if (countryHasFeature("trElections", countryId)) {
        // Cumhuriyet Senatosu (1961-1980): see TR_SENATE_CYCLE_PERIOD_HOURS
        // and `trSenato` in cycleAnchorContext.ts for the simplification
        // note (full-chamber renewal, no partial/class renewal modeled).
        // `null` anchor era-gates the cycle OFF (every preset except 1953).
        const anchor = anchors.trSenato;
        if (anchor == null) return null;
        const endTurn = cycle === 1 ? anchor : anchor + (cycle - 1) * TR_SENATE_CYCLE_PERIOD_HOURS;
        return {
          endTurn,
          primaryEndTurn: endTurn - dur.generalDurationHours,
          startTurn: cycle === 1 ? 1 : endTurn - dur.durationHours,
        };
      }
      // IT: Senato della Repubblica and Camera dei Deputati have been elected
      // on the same day for the entire life of the Republic (both dissolve
      // together) — ride the itCamera anchor. This is historically accurate,
      // not a simplification.
      const endTurn =
        cycle === 1
          ? anchors.itCamera
          : anchors.itCamera + (cycle - 1) * IT_SENATO_CYCLE_PERIOD_HOURS;
      return {
        endTurn,
        primaryEndTurn: endTurn - dur.generalDurationHours,
        startTurn: cycle === 1 ? 1 : endTurn - dur.durationHours,
      };
    }
    case "snap_shugiin":
    case "snap_commons":
    case "snap_bundestag":
    case "snap_lowerChamber":
      // Snap elections have fixed short durations; no canonical LARP anchor.
      return null;
    default:
      return null;
  }
}

export interface PickNextCanonicalCycleParams extends Omit<CanonicalCycleParams, "cycle"> {
  /** Previous cycle for this race (0 if none completed yet). */
  prevCycle: number;
  currentTurn: number;
  /** Floor on remaining primary hours at currentTurn. Default 24. */
  minPrimaryHours?: number;
  /** Floor on remaining general hours at currentTurn. Default 24. */
  minGeneralHours?: number;
  /** Safety bound on forward walk when gate fails. Default 20. */
  maxSkip?: number;
}

export interface PickedCanonicalCycle extends CanonicalCycleTurns {
  cycle: number;
}

/**
 * Walk forward from `prevCycle + 1` on the canonical LARP schedule and return
 * the first cycle whose remaining primary AND general windows at `currentTurn`
 * meet the configured minima. Returns null if no cycle within `maxSkip`
 * iterations satisfies the gate (indicates a misconfiguration; caller should
 * log and skip rather than spawn a stub).
 *
 * Remaining-window math:
 *   effectivePrimaryStart = max(canonicalStartTurn, currentTurn)
 *   primaryHoursLeft      = primaryEndTurn − effectivePrimaryStart
 *   generalHoursLeft      = endTurn        − max(primaryEndTurn, currentTurn)
 *
 * Both values are allowed to be negative (cycle is in the past) or zero — the
 * gate accepts only when both ≥ their respective minima.
 */
export function pickNextCanonicalCycle(
  params: PickNextCanonicalCycleParams
): PickedCanonicalCycle | null {
  const {
    prevCycle,
    currentTurn,
    minPrimaryHours = 24,
    minGeneralHours = 24,
    maxSkip = 20,
  } = params;

  // Pre-iteration "founding" cycle: while the founding phase is active, every
  // in-scope race runs a one-off short campaign (cycle 0) starting NOW,
  // ignoring the historical anchor, so all staggered classes seat together and
  // the whole world enters the real game with a fresh synchronized mandate.
  // A FIXED 24h primary + 24h general is used for EVERY race (not each body's
  // multi-year canonical term) so the whole founding phase resolves in ~48
  // turns instead of dragging on until the US Senate's 288-turn term ends.
  // Respect era-gates: if the type has no canonical schedule this era (probe
  // returns null — e.g. ES 1953 Franco, or snap_* types), don't found it.
  if (params.ctx?.preIterationActive) {
    const probe = canonicalTurnsForCycle({ ...params, cycle: 1 });
    if (!probe) return null;
    const isRp = params.ctx.regionMode === "rp";
    const primaryHours = params.ctx.foundingPrimaryHours ?? (isRp ? 0 : FOUNDING_PRIMARY_HOURS);
    const generalHours = params.ctx.foundingGeneralHours ?? (isRp ? 12 : FOUNDING_GENERAL_HOURS);
    const startTurn = currentTurn;
    const primaryEndTurn = currentTurn + primaryHours;
    const endTurn = primaryEndTurn + generalHours;
    return { cycle: 0, startTurn, primaryEndTurn, endTurn };
  }

  const isRpMode = params.ctx?.regionMode === "rp";

  for (let i = 0; i < maxSkip; i++) {
    const cycle = prevCycle + 1 + i;
    const turns = canonicalTurnsForCycle({ ...params, cycle });
    if (!turns) return null;

    if (isRpMode) {
      const generalHours = 12;
      const startTurn = turns.endTurn - generalHours;
      const primaryEndTurn = startTurn;
      const endTurn = Math.max(turns.endTurn, startTurn + generalHours);
      const generalHoursLeft = endTurn - Math.max(primaryEndTurn, currentTurn);
      if (generalHoursLeft >= Math.min(minGeneralHours, generalHours)) {
        return { cycle, startTurn, primaryEndTurn, endTurn };
      }
      continue;
    }

    const { startTurn, primaryEndTurn, endTurn } = turns;
    const effectivePrimaryStart = Math.max(startTurn, currentTurn);
    const primaryHoursLeft = primaryEndTurn - effectivePrimaryStart;
    const generalHoursLeft = endTurn - Math.max(primaryEndTurn, currentTurn);

    // Opening calendars can clip the first primary; later cycles keep their minima.
    const provincialFloor = caOpeningProvincialPrimaryFloor({
      countryId: params.countryId,
      electionType: params.electionType,
      preset: params.ctx?.preset,
      cycle,
      currentTurn,
      endTurn,
      primaryEndTurn,
      preIterationTurns: params.ctx?.preIterationTurns,
      minPrimaryHours,
    });
    const primaryFloor =
      provincialFloor ??
      (countryHasFeature("usElections", params.countryId) &&
      params.ctx?.preset === "2027-default" &&
      cycle === 1 &&
      endTurn - (params.ctx.preIterationTurns ?? 0) === 48
        ? Math.min(minPrimaryHours, 23)
        : minPrimaryHours);
    if (primaryHoursLeft >= primaryFloor && generalHoursLeft >= minGeneralHours) {
      return { cycle, startTurn, primaryEndTurn, endTurn };
    }
  }
  return null;
}

/**
 * Convert a LARP turn number into a wall-clock Date, anchored on the
 * `currentTurn`'s reference timestamp (`ref`). 1 turn = 1 real hour.
 */
export function turnToWallClock(turn: number, ref: Date, currentTurn: number): Date {
  const MS_PER_TURN = 3_600_000;
  return new Date(ref.getTime() + (turn - currentTurn) * MS_PER_TURN);
}
