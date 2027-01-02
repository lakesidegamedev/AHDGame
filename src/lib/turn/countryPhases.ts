import { runInLanes } from "@/lib/turn/settlementLanes";
/**
 * src/lib/turn/countryPhases.ts
 *
 * Country-specific turn phase registry.
 *
 * Isolates per-country phase hooks from the main turn orchestrator so that
 * adding a new country means adding an entry here - not editing turnSystem.ts.
 */

import type { Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import {
  getCountryConfig,
  hasConfidenceVoteMechanism,
  COUNTRY_CONFIGS,
} from "@/lib/constants/countries";
import { getFullSimulationCountryIds } from "@/lib/country/countryTier";
import type { Election } from "@/lib/db/types";
import { MS_PER_TURN } from "@/lib/constants/turnTime";
import {
  runBillLifecycleForCountry,
  runBillLifecycleForConfiguredCountry,
  runBillLifecycleForJP,
} from "@/lib/turn/billLifecycle/dispatch";
import type { BillLifecycleRuntimeContext } from "@/lib/turn/billLifecycle/types";
import { UK_NATIONAL_CONFIG } from "@/lib/countries/uk/elections/billLifecycle";
import { IE_NATIONAL_CONFIG } from "@/lib/countries/ie/elections/billLifecycle";
import { DE_NATIONAL_CONFIG } from "@/lib/countries/de/elections/billLifecycle";
import {
  processCNBillLifecycle,
  processRUBillLifecycle,
  processDDBillLifecycle,
  processPLBillLifecycle,
  processCSBillLifecycle,
  processHUBillLifecycle,
  processROBillLifecycle,
  processBGBillLifecycle,
  processYUBillLifecycle,
  processUKRBillLifecycle,
  processBLRBillLifecycle,
  processBALBillLifecycle,
  processOnePartyBillLifecycleForCountry,
} from "@/lib/turn/onePartyBillLifecycle";
import {
  ensureROPresidentialElection,
  ensureTRPresidentialElection,
} from "@/lib/elections/scheduling/countries/rp2027ExpandedSpecs";
import {
  ensureUKElections,
  ensureUKRegionalCouncilElections,
  ensureUKGovernorElections,
  ensureIEElections,
  ensureIEUachtaranElections,
  ensureIELocalCouncilElections,
  ensureIECathaoirleachElections,
  ensureDEElections,
  ensureDELandtagElections,
  ensureDEMinisterPresidentElections,
  ensureCNElections,
  ensureCNPeoplesCongressElections,
  ensureCNGovernorElections,
  ensureBRElections,
  ensureBRSenateElections,
  ensureBRGovernorElections,
  ensureBRPresidentialElection,
  ensureRUSupremeSovietElections,
  ensureRUNationalitiesElections,
  ensureRURepublicSovietElections,
  ensureRUGovernorElections,
  ensureRUUnionCongressElections,
  ensureRUDumaElections,
  ensureRUPresidentialElection,
  ensureDDVolkskammerElections,
  ensureDDLandAssemblyElections,
  ensureDDGovernorElections,
  ensureNGElections,
  ensureNGSenateElections,
  ensureNGGovernorElections,
  ensureNGRegionalCouncilElections,
  ensureNGPresidentialElection,
  ensureSCOElections,
  ensureWALElections,
  ensureFRElections,
  ensureFRSenateElections,
  ensureFRPresidentialElection,
  ensureITElections,
  ensureITSenateElections,
  ensureESElections,
  ensureESSenateElections,
  ensureSEElections,
  ensureTRElections,
  ensureGRElections,
  ensureATElections,
  ensureFIElections,
  ensureTRSenateElections,
  ensurePLElections,
  ensurePLSenateElections,
  ensurePLPresidentialElection,
  ensureCSElections,
  ensureCSNationsElections,
  ensureHUElections,
  ensureROElections,
  ensureBGElections,
  ensureYUElections,
  ensureUKRElections,
  ensureUKRRadaElections,
  ensureUKRPresidentialElection,
  ensureBLRElections,
  ensureBALElections,
  ensureSCOGovernorElections,
  ensureWALGovernorElections,
  ensureSCORegionalCouncilElections,
  ensureWALRegionalCouncilElections,
  ensureMXDeputiesElections,
  ensureMXSenateElections,
  ensureMXPresidentialElection,
  ensureZANationalAssemblyElections,
  ensureARDeputiesElections,
  ensureARSenateElections,
  ensureARPresidentialElection,
  ensureINLokSabhaElections,
  ensureINRajyaSabhaElections,
  ensureAUHouseElections,
  ensureAUSenateElections,
  ensureKRNationalAssemblyElections,
  ensureKRPresidentialElection,
  ensureTWLegislativeYuanElections,
  ensureTWPresidentialElection,
  ensureSAMajlisAlShuraElections,
  ensureIRMajlisElections,
  ensureIRPresidentialElection,
} from "@/lib/elections/scheduling";
import {
  getParliamentaryCountryIds,
  updateParliamentaryGovernmentSeats,
  processParliamentaryGovernmentVotes,
  processParliamentaryNPPAutoAye,
  failInProgressBills,
  cancelActiveNoConfidenceVotes,
  openConfidenceMotionForIncumbent,
  updateSeatCountsOnly,
  syncRulingPartyIdFromFormedGovernment,
} from "@/lib/turn/parliamentaryGovernment";
import type { CompletedSnapConfidence } from "./snapConfidence";
import { processPMVacancyDeadlines } from "@/lib/turn/pmVacancyDeadline";
import { appointNppPrimeMinister } from "@/lib/nppAutonomy/appointNppPrimeMinister";
import { syncCoalitionRefusals } from "@/lib/government/coalitionRefusalState";

// Per-country seat update overrides (UK has a legacy seed fallback on first run)
import { updateGovernmentSeats as updateUKGovernmentSeats } from "@/lib/countries/uk/governmentFormation";
import { getDb } from "@/lib/mongodb";
import { getGameStatePreset } from "@/lib/db/collections/gameState";
import { JP_ELECTIONS } from "@/lib/countries/jp/elections";
import { CA_ELECTIONS } from "@/lib/countries/ca/elections";
import { QC_ELECTIONS } from "@/lib/countries/qc/elections";
import { AB_ELECTIONS } from "@/lib/countries/ab/elections";
import { RTX_ELECTIONS } from "@/lib/countries/rtx/elections";
import { NEN_ELECTIONS } from "@/lib/countries/nen/elections";
import { RCA_ELECTIONS } from "@/lib/countries/rca/elections";
import { JP_BILL_PHASE_SHAPE } from "@/lib/countries/jp/elections/billLifecycle";
import { getElectionsCollection } from "@/lib/db/collections/elections";

/** Countries that need a custom updateGovernmentSeats wrapper (e.g. for legacy seed). */
const SEAT_UPDATE_OVERRIDES: Partial<Record<CountryId, (currentTurn?: number) => Promise<void>>> = {
  UK: updateUKGovernmentSeats,
};

// ─── Bill lifecycle registry ──────────────────────────────────────────────────

export interface CountryBillPhaseEntry {
  phaseName:
    | "scoBillLifecycle"
    | "walBillLifecycle"
    | "caBillLifecycle"
    | "qcBillLifecycle"
    | "abBillLifecycle"
    | "rtxBillLifecycle"
    | "nenBillLifecycle"
    | "rcaBillLifecycle"
    | "ukBillLifecycle"
    | "jpBillLifecycle"
    | "ieBillLifecycle"
    | "deBillLifecycle"
    | "cnBillLifecycle"
    | "ruBillLifecycle"
    | "ddBillLifecycle"
    | "plBillLifecycle"
    | "csBillLifecycle"
    | "huBillLifecycle"
    | "roBillLifecycle"
    | "bgBillLifecycle"
    | "yuBillLifecycle"
    | "ukrBillLifecycle"
    | "blrBillLifecycle"
    | "balBillLifecycle"
    | "frBillLifecycle"
    | "itBillLifecycle"
    | "esBillLifecycle"
    | "seBillLifecycle"
    | "trBillLifecycle"
    | "atBillLifecycle"
    | "fiBillLifecycle"
    | "grBillLifecycle"
    | "brBillLifecycle"
    | "ngBillLifecycle"
    | "irBillLifecycle"
    | "inBillLifecycle"
    | "auBillLifecycle"
    | "krBillLifecycle"
    | "twBillLifecycle"
    | "mxBillLifecycle"
    | "zaBillLifecycle"
    | "arBillLifecycle"
    | "saBillLifecycle";
  fn: (deadlineNow: Date, context?: BillLifecycleRuntimeContext) => Promise<unknown>;
  emptyResult: Record<string, number | boolean>;
}

export const COUNTRY_BILL_PHASES: Partial<Record<CountryId, CountryBillPhaseEntry>> = {
  SCO: {
    phaseName: "scoBillLifecycle",
    fn: (now, context) => runBillLifecycleForConfiguredCountry("SCO", now, context),
    emptyResult: { enacted: 0, failed: 0 },
  },
  WAL: {
    phaseName: "walBillLifecycle",
    fn: (now, context) => runBillLifecycleForConfiguredCountry("WAL", now, context),
    emptyResult: { enacted: 0, failed: 0 },
  },
  QC: {
    phaseName: "qcBillLifecycle",
    fn: (now, context) => runBillLifecycleForConfiguredCountry("QC", now, context),
    emptyResult: { enacted: 0, failed: 0 },
  },
  AB: {
    phaseName: "abBillLifecycle",
    fn: (now, context) => runBillLifecycleForConfiguredCountry("AB", now, context),
    emptyResult: { enacted: 0, failed: 0 },
  },
  RTX: {
    phaseName: "rtxBillLifecycle",
    fn: (now, context) => runBillLifecycleForConfiguredCountry("RTX", now, context),
    emptyResult: { enacted: 0, failed: 0 },
  },
  NEN: {
    phaseName: "nenBillLifecycle",
    fn: (now, context) => runBillLifecycleForConfiguredCountry("NEN", now, context),
    emptyResult: { enacted: 0, failed: 0 },
  },
  RCA: {
    phaseName: "rcaBillLifecycle",
    fn: (now, context) => runBillLifecycleForConfiguredCountry("RCA", now, context),
    emptyResult: { enacted: 0, failed: 0 },
  },
  CA: {
    phaseName: "caBillLifecycle",
    fn: (now, context) => runBillLifecycleForConfiguredCountry("CA", now, context),
    emptyResult: { enacted: 0, failed: 0 },
  },
  UK: {
    phaseName: "ukBillLifecycle",
    fn: (now, context) => runBillLifecycleForCountry(UK_NATIONAL_CONFIG, now, context),
    emptyResult: { enacted: 0, failed: 0 },
  },
  DE: {
    phaseName: "deBillLifecycle",
    fn: (now, context) => runBillLifecycleForCountry(DE_NATIONAL_CONFIG, now, context),
    emptyResult: { enacted: 0, failed: 0 },
  },
  JP: { ...JP_BILL_PHASE_SHAPE, fn: runBillLifecycleForJP },
  IE: {
    phaseName: "ieBillLifecycle",
    fn: (now, context) => runBillLifecycleForCountry(IE_NATIONAL_CONFIG, now, context),
    emptyResult: { enacted: 0, failed: 0 },
  },
  CN: {
    phaseName: "cnBillLifecycle",
    fn: processCNBillLifecycle,
    emptyResult: { enacted: 0, failed: 0 },
  },
  // RU resolves the active Union, Congress or Assembly, retaining older-era rules.
  RU: {
    phaseName: "ruBillLifecycle",
    fn: processRUBillLifecycle,
    emptyResult: { enacted: 0, failed: 0 },
  },
  // DD: the GDR Volkskammer - unicameral one-party lifecycle (CN pattern, no
  // upper-chamber crossover). Without this entry DD-proposed bills never
  // enact/fail and the one-party legitimacy/confidence/escalation drift never
  // ticks for DD (mirrors CN/RU, which each have their own entry).
  DD: {
    phaseName: "ddBillLifecycle",
    fn: processDDBillLifecycle,
    emptyResult: { enacted: 0, failed: 0 },
  },
  // One-party baseline or the country's democratic 1991 chamber lifecycle.
  PL: {
    phaseName: "plBillLifecycle",
    fn: processPLBillLifecycle,
    emptyResult: { enacted: 0, failed: 0 },
  },
  CS: {
    phaseName: "csBillLifecycle",
    fn: processCSBillLifecycle,
    emptyResult: { enacted: 0, failed: 0 },
  },
  HU: {
    phaseName: "huBillLifecycle",
    fn: processHUBillLifecycle,
    emptyResult: { enacted: 0, failed: 0 },
  },
  RO: {
    phaseName: "roBillLifecycle",
    fn: processROBillLifecycle,
    emptyResult: { enacted: 0, failed: 0 },
  },
  BG: {
    phaseName: "bgBillLifecycle",
    fn: processBGBillLifecycle,
    emptyResult: { enacted: 0, failed: 0 },
  },
  YU: {
    phaseName: "yuBillLifecycle",
    fn: processYUBillLifecycle,
    emptyResult: { enacted: 0, failed: 0 },
  },
  // Union republics - same unicameral one-party lifecycle as the satellites.
  UKR: {
    phaseName: "ukrBillLifecycle",
    fn: processUKRBillLifecycle,
    emptyResult: { enacted: 0, failed: 0 },
  },
  BLR: {
    phaseName: "blrBillLifecycle",
    fn: processBLRBillLifecycle,
    emptyResult: { enacted: 0, failed: 0 },
  },
  BAL: {
    phaseName: "balBillLifecycle",
    fn: processBALBillLifecycle,
    emptyResult: { enacted: 0, failed: 0 },
  },
  FR: {
    phaseName: "frBillLifecycle",
    fn: (now, context) => runBillLifecycleForConfiguredCountry("FR", now, context),
    emptyResult: { enacted: 0, failed: 0 },
  },
  IT: {
    phaseName: "itBillLifecycle",
    fn: (now, context) => runBillLifecycleForConfiguredCountry("IT", now, context),
    emptyResult: { enacted: 0, failed: 0 },
  },
  ES: {
    phaseName: "esBillLifecycle",
    fn: (now, context) => runBillLifecycleForConfiguredCountry("ES", now, context),
    emptyResult: { enacted: 0, failed: 0 },
  },
  SE: {
    phaseName: "seBillLifecycle",
    fn: (now, context) => runBillLifecycleForConfiguredCountry("SE", now, context),
    emptyResult: { enacted: 0, failed: 0 },
  },
  TR: {
    phaseName: "trBillLifecycle",
    fn: (now, context) => runBillLifecycleForConfiguredCountry("TR", now, context),
    emptyResult: { enacted: 0, failed: 0 },
  },
  AT: {
    phaseName: "atBillLifecycle",
    fn: (now, context) => runBillLifecycleForConfiguredCountry("AT", now, context),
    emptyResult: { enacted: 0, failed: 0 },
  },
  FI: {
    phaseName: "fiBillLifecycle",
    fn: (now, context) => runBillLifecycleForConfiguredCountry("FI", now, context),
    emptyResult: { enacted: 0, failed: 0 },
  },
  GR: {
    phaseName: "grBillLifecycle",
    fn: (now, context) => runBillLifecycleForConfiguredCountry("GR", now, context),
    emptyResult: { enacted: 0, failed: 0 },
  },
  BR: {
    phaseName: "brBillLifecycle",
    fn: (now, context) => runBillLifecycleForConfiguredCountry("BR", now, context),
    emptyResult: { enacted: 0, failed: 0 },
  },
  NG: {
    phaseName: "ngBillLifecycle",
    fn: (now, context) => runBillLifecycleForConfiguredCountry("NG", now, context),
    emptyResult: { enacted: 0, failed: 0 },
  },
  IR: {
    phaseName: "irBillLifecycle",
    fn: (now, context) => runBillLifecycleForConfiguredCountry("IR", now, context),
    emptyResult: { enacted: 0, failed: 0 },
  },
  IN: {
    phaseName: "inBillLifecycle",
    fn: (now, context) => runBillLifecycleForConfiguredCountry("IN", now, context),
    emptyResult: { enacted: 0, failed: 0 },
  },
  AU: {
    phaseName: "auBillLifecycle",
    fn: (now, context) => runBillLifecycleForConfiguredCountry("AU", now, context),
    emptyResult: { enacted: 0, failed: 0 },
  },
  KR: {
    phaseName: "krBillLifecycle",
    fn: (now, context) => runBillLifecycleForConfiguredCountry("KR", now, context),
    emptyResult: { enacted: 0, failed: 0 },
  },
  TW: {
    phaseName: "twBillLifecycle",
    fn: (now, context) => runBillLifecycleForConfiguredCountry("TW", now, context),
    emptyResult: { enacted: 0, failed: 0 },
  },
  MX: {
    phaseName: "mxBillLifecycle",
    fn: (now, context) => runBillLifecycleForConfiguredCountry("MX", now, context),
    emptyResult: { enacted: 0, failed: 0 },
  },
  ZA: {
    phaseName: "zaBillLifecycle",
    fn: (now, context) => runBillLifecycleForConfiguredCountry("ZA", now, context),
    emptyResult: { enacted: 0, failed: 0 },
  },
  AR: {
    phaseName: "arBillLifecycle",
    fn: (now, context) => runBillLifecycleForConfiguredCountry("AR", now, context),
    emptyResult: { enacted: 0, failed: 0 },
  },
  SA: {
    phaseName: "saBillLifecycle",
    fn: (now, context) => processOnePartyBillLifecycleForCountry("SA", now, context),
    emptyResult: { enacted: 0, failed: 0 },
  },
};

// ─── Election coverage registry ───────────────────────────────────────────────

export interface CountryElectionPhaseEntry {
  name: string;
  /**
   * The turn registry passes the authoritative in-flight turn (`newTurn`)
   * as `currentTurn`. Spawners must use it instead of the persisted
   * `gameState.currentTurn`, which still holds the prior turn until the end
   * of `processTurn` (#2060). Optional so bootstrap and admin callers that
   * run outside a turn keep working: they fall back to the persisted turn.
   */
  fn: (gameNow: Date, currentTurn?: number) => Promise<unknown>;
}

export const COUNTRY_ELECTION_PHASES: Partial<Record<CountryId, CountryElectionPhaseEntry[]>> = {
  UK: [
    { name: "ukElections", fn: ensureUKElections },
    { name: "ukRegionalCouncilElections", fn: ensureUKRegionalCouncilElections },
    { name: "ukGovernorElections", fn: ensureUKGovernorElections },
  ],
  JP: JP_ELECTIONS.electionPhases,
  CA: CA_ELECTIONS.electionPhases,
  // Successor country: no-op until a Quebec referendum carries.
  QC: QC_ELECTIONS.electionPhases,
  // Successor country: no-op until an Alberta referendum carries.
  AB: AB_ELECTIONS.electionPhases,
  // Successor country: no-op until an Texas referendum carries.
  RTX: RTX_ELECTIONS.electionPhases,
  // Successor country: no-op until an New England referendum carries.
  NEN: NEN_ELECTIONS.electionPhases,
  // Successor country: no-op until an California referendum carries.
  RCA: RCA_ELECTIONS.electionPhases,
  IE: [
    { name: "ieElections", fn: ensureIEElections },
    { name: "ieUachtaranElections", fn: ensureIEUachtaranElections },
    { name: "ieLocalCouncilElections", fn: ensureIELocalCouncilElections },
    { name: "ieCathaoirleachElections", fn: ensureIECathaoirleachElections },
  ],
  DE: [
    { name: "deElections", fn: ensureDEElections },
    { name: "deLandtagElections", fn: ensureDELandtagElections },
    // MP spawner mirrors live Landtag timing - must run after deLandtagElections
    // so the Landtag election is in the DB to sync against on the same turn.
    { name: "deMinisterPresidentElections", fn: ensureDEMinisterPresidentElections },
  ],
  CN: [
    { name: "cnElections", fn: ensureCNElections },
    { name: "cnPeoplesCongressElections", fn: ensureCNPeoplesCongressElections },
    { name: "cnGovernorElections", fn: ensureCNGovernorElections },
  ],
  // BR was seeded at bootstrap but never registered for per-turn respawn, so
  // Câmara races died permanently once resolved. One family, always-live.
  // The Senate had no spawner at all (not even a dead one) - 81 seats never
  // held a single election and only ever vacated.
  BR: [
    { name: "brElections", fn: ensureBRElections },
    { name: "brSenateElections", fn: ensureBRSenateElections },
    { name: "brGovernorElections", fn: ensureBRGovernorElections },
    { name: "brPresidentialElection", fn: ensureBRPresidentialElection },
  ],
  // RU phases are status-gated no-ops while RU is `coming-soon` (gated in each
  // ensure fn) and era-gated by null anchors outside the Cold-War presets;
  // per-game countryGameStates enablement (1953/1979) activates the full cycle.
  RU: [
    { name: "ruSupremeSovietElections", fn: ensureRUSupremeSovietElections },
    { name: "ruNationalitiesElections", fn: ensureRUNationalitiesElections },
    { name: "ruRepublicSovietElections", fn: ensureRURepublicSovietElections },
    { name: "ruGovernorElections", fn: ensureRUGovernorElections },
    // 1991 Soviet Congress of People's Deputies; gated to the Union constitution.
    { name: "ruUnionCongressElections", fn: ensureRUUnionCongressElections },
    // 2027 Russian Federation State Duma and direct presidential elections.
    { name: "ruDumaElections", fn: ensureRUDumaElections },
    { name: "ruPresidentialElection", fn: ensureRUPresidentialElection },
  ],
  // DD Volkskammer + Land assemblies + Land First Secretaries: status-gated,
  // era-gated (null anchor outside 1953/1979) like RU, per-game countryGameStates
  // enablement (1953/1979 PLAYER) activates them. Land assemblies must spawn
  // before governors so the First Secretary queue has legislature NPPs to
  // sponsor through.
  DD: [
    { name: "ddVolkskammerElections", fn: ensureDDVolkskammerElections },
    { name: "ddLandAssemblyElections", fn: ensureDDLandAssemblyElections },
    { name: "ddGovernorElections", fn: ensureDDGovernorElections },
  ],
  // Eastern bloc Tier-1 assembly cycles (DD regional-delegate pattern;
  // NPP-governed / beta-active gate). Successor-era chambers use their own
  // anchors; Cold War lower chambers retain the DD Volkskammer schedule.
  PL: [
    { name: "plSejmElections", fn: ensurePLElections },
    { name: "plSenateElections", fn: ensurePLSenateElections },
    { name: "plPresidentialElection", fn: ensurePLPresidentialElection },
  ],
  CS: [
    { name: "csChamberOfThePeopleElections", fn: ensureCSElections },
    { name: "csChamberOfNationsElections", fn: ensureCSNationsElections },
  ],
  HU: [{ name: "huNationalAssemblyElections", fn: ensureHUElections }],
  RO: [
    { name: "roGrandNationalAssemblyElections", fn: ensureROElections },
    { name: "roPresidentialElection", fn: ensureROPresidentialElection },
  ],
  BG: [{ name: "bgNationalAssemblyElections", fn: ensureBGElections }],
  YU: [{ name: "yuFederalAssemblyElections", fn: ensureYUElections }],
  // Union republics - republican Supreme Soviets. Same registry shape as the
  // satellites, different canonical anchor (see ensureUKRElections).
  UKR: [
    { name: "ukrSupremeSovietElections", fn: ensureUKRElections },
    { name: "ukrRadaElections", fn: ensureUKRRadaElections },
    { name: "ukrPresidentialElection", fn: ensureUKRPresidentialElection },
  ],
  BLR: [{ name: "blrSupremeSovietElections", fn: ensureBLRElections }],
  BAL: [{ name: "balSupremeSovietElections", fn: ensureBALElections }],
  // NG phases are no-ops while NG is `coming-soon` (gated in each ensure fn);
  // flipping NG's status activates the full cycle.
  NG: [
    { name: "ngElections", fn: ensureNGElections },
    { name: "ngSenateElections", fn: ensureNGSenateElections },
    { name: "ngGovernorElections", fn: ensureNGGovernorElections },
    { name: "ngRegionalCouncilElections", fn: ensureNGRegionalCouncilElections },
    { name: "ngPresidentialElection", fn: ensureNGPresidentialElection },
  ],
  // Seceded devolved chambers - no-op until the country is stood up (SP2b/c).
  SCO: [
    { name: "scoElections", fn: ensureSCOElections },
    { name: "scoGovernorElections", fn: ensureSCOGovernorElections },
    { name: "scoRegionalCouncilElections", fn: ensureSCORegionalCouncilElections },
  ],
  WAL: [
    { name: "walElections", fn: ensureWALElections },
    { name: "walGovernorElections", fn: ensureWALGovernorElections },
    { name: "walRegionalCouncilElections", fn: ensureWALRegionalCouncilElections },
  ],
  // Beta parliamentary countries: no-ops while `coming-soon` (gated on
  // runtime country status inside each ensure fn). ES era-gates: 1953-default
  // spawns nothing (Franco dictatorship). Upper chambers are sibling phases to
  // the lower-chamber spawner, sourced from `state.stateSenateSeats` instead of
  // `houseDistricts`. SE has no elected upper chamber (unicameral since 1970).
  FR: [
    { name: "frElections", fn: ensureFRElections },
    { name: "frSenateElections", fn: ensureFRSenateElections },
    { name: "frPresidentialElection", fn: ensureFRPresidentialElection },
  ],
  IT: [
    { name: "itElections", fn: ensureITElections },
    { name: "itSenateElections", fn: ensureITSenateElections },
  ],
  ES: [
    { name: "esElections", fn: ensureESElections },
    { name: "esSenateElections", fn: ensureESSenateElections },
  ],
  SE: [{ name: "seElections", fn: ensureSEElections }],
  TR: [
    { name: "trElections", fn: ensureTRElections },
    { name: "trSenateElections", fn: ensureTRSenateElections },
    { name: "trPresidentialElection", fn: ensureTRPresidentialElection },
  ],
  // Split out of TR's phase, where they had been piggybacking: unrelated
  // countries whose elections only ran while Turkey's phase ran.
  GR: [{ name: "grElections", fn: ensureGRElections }],
  AT: [{ name: "atElections", fn: ensureATElections }],
  FI: [{ name: "fiElections", fn: ensureFIElections }],
  MX: [
    { name: "mxDeputiesElections", fn: ensureMXDeputiesElections },
    { name: "mxSenateElections", fn: ensureMXSenateElections },
    { name: "mxPresidentialElection", fn: ensureMXPresidentialElection },
  ],
  ZA: [{ name: "zaNationalAssemblyElections", fn: ensureZANationalAssemblyElections }],
  AR: [
    { name: "arDeputiesElections", fn: ensureARDeputiesElections },
    { name: "arSenateElections", fn: ensureARSenateElections },
    { name: "arPresidentialElection", fn: ensureARPresidentialElection },
  ],
  IN: [
    { name: "inLokSabhaElections", fn: ensureINLokSabhaElections },
    { name: "inRajyaSabhaElections", fn: ensureINRajyaSabhaElections },
  ],
  AU: [
    { name: "auHouseElections", fn: ensureAUHouseElections },
    { name: "auSenateElections", fn: ensureAUSenateElections },
  ],
  KR: [
    { name: "krNationalAssemblyElections", fn: ensureKRNationalAssemblyElections },
    { name: "krPresidentialElection", fn: ensureKRPresidentialElection },
  ],
  TW: [
    { name: "twLegislativeYuanElections", fn: ensureTWLegislativeYuanElections },
    { name: "twPresidentialElection", fn: ensureTWPresidentialElection },
  ],
  SA: [{ name: "saMajlisAlShuraElections", fn: ensureSAMajlisAlShuraElections }],
  IR: [
    { name: "irMajlisElections", fn: ensureIRMajlisElections },
    { name: "irPresidentialElection", fn: ensureIRPresidentialElection },
  ],
};

// ─── Parliamentary government helpers ─────────────────────────────────────────

const LOWER_CHAMBER_ELECTION_TYPE_OVERRIDES: Partial<Record<CountryId, string>> = {
  IR: "irMajlis",
  MX: "mxDeputies",
  AU: "auHouse",
  KR: "krNationalAssembly",
  ZA: "zaNationalAssembly",
  AR: "arDeputies",
  UKR: "radaDeputy",
  RU: "dumaDeputy",
};

function lowerChamberElectionTypesFor(
  countryId: CountryId,
  preset: string | undefined
): { regular: string[]; snap: string[] } {
  const key = getCountryConfig(countryId, preset).legislature.lowerChamber.key;
  const override = LOWER_CHAMBER_ELECTION_TYPE_OVERRIDES[countryId];
  const regular = override && override !== key ? [key, override] : [key];
  const snap = regular.map((t) => `snap_${t}`);
  return { regular, snap };
}

/**
 * Runs post-election government-formation phases for ALL parliamentary countries.
 *
 * For each parliamentary country, checks if a lower chamber election resolved
 * this turn. If so, resets the government to "pending" for new PM appointment.
 *
 * Short-circuits when generalResolved is 0 to avoid unnecessary DB reads.
 */
export async function runPostElectionGovernmentPhases(
  db: Db,
  gameNow: Date,
  generalResolved: number,
  currentTurn?: number
): Promise<{
  governmentFormed: Partial<Record<CountryId, boolean>>;
  completedSnaps: CompletedSnapConfidence[];
}> {
  const governmentFormed: Partial<Record<CountryId, boolean>> = {};
  const completedSnaps: CompletedSnapConfidence[] = [];
  const preset = await getGameStatePreset(db);

  if (generalResolved > 0) {
    // Iterate every REGISTERED country with a configured lower chamber (US
    // included), not the raw COUNTRY_ORDER: merged-away countries stay in the
    // static list and must stop being visited. Background countries have no
    // legislature.
    const registered = new Set(await getFullSimulationCountryIds(db));
    const countryIds = [...registered].filter(
      (id) => COUNTRY_CONFIGS[id].legislature.lowerChamber.key
    );
    const parliamentary = new Set(getParliamentaryCountryIds(preset));

    const electionTypes = [
      ...new Set(
        countryIds.flatMap((id) => {
          const { regular, snap } = lowerChamberElectionTypesFor(id, preset);
          return [...regular, ...snap];
        })
      ),
    ];
    const [recent, live] = await Promise.all([
      (await getElectionsCollection(db))
        .find(
          {
            countryId: { $in: countryIds },
            electionType: { $in: electionTypes },
            status: { $in: ["completed", "resolved"] },
            updatedAt: { $gte: new Date(gameNow.getTime() - MS_PER_TURN) },
          },
          { projection: { countryId: 1, electionType: 1, cycle: 1, startTurn: 1, endTurn: 1 } }
        )
        .sort({ updatedAt: -1, _id: -1 })
        .toArray(),
      (await getElectionsCollection(db))
        .find(
          {
            countryId: { $in: countryIds },
            electionType: { $in: electionTypes },
            status: { $in: ["active", "upcoming"] },
          },
          { projection: { countryId: 1, electionType: 1, cycle: 1, startTurn: 1 } }
        )
        .toArray(),
    ]);
    const recentByCountry = new Map<CountryId, Election>();
    for (const election of recent) {
      const { regular, snap } = lowerChamberElectionTypesFor(election.countryId, preset);
      if (
        (regular.includes(election.electionType) || snap.includes(election.electionType)) &&
        !recentByCountry.has(election.countryId)
      )
        recentByCountry.set(election.countryId, election);
    }
    const liveSlates = new Set(live.map((e) => `${e.countryId}:${e.electionType}:${e.cycle}`));

    const liveSnaps = new Set(live.map((e) => `${e.countryId}:${e.electionType}:${e.startTurn}`));

    await runInLanes(countryIds, 8, async (countryId) => {
      const config = getCountryConfig(countryId, preset);
      const { snap } = lowerChamberElectionTypesFor(countryId, preset);

      const recentElection = recentByCountry.get(countryId);
      if (!recentElection) return;
      const isSnap = snap.includes(recentElection.electionType);
      // A next-cycle staged race must not block completion of this slate.
      if (
        isSnap
          ? liveSnaps.has(`${countryId}:${recentElection.electionType}:${recentElection.startTurn}`)
          : liveSlates.has(`${countryId}:${recentElection.electionType}:${recentElection.cycle}`)
      )
        return;

      // Dissolution slate-clearing (Goal 4): runs for every country with a
      // lower chamber. VONC cancel is idempotent / safe no-op for countries
      // without VONC (e.g., US).
      await failInProgressBills(db, countryId, gameNow);
      await cancelActiveNoConfidenceVotes(db, countryId, gameNow);

      // S#17: instead of vacating the PM outright on regular election
      // resolution, try to open a confidence motion and refresh seat
      // counts. The motion's resolution triggers vacate on failure with
      // no alternative seated (resolveParliamentaryAppointmentVote).
      if (parliamentary.has(countryId) && hasConfidenceVoteMechanism(config)) {
        await openConfidenceMotionForIncumbent(db, countryId, gameNow);
        await updateSeatCountsOnly(db, countryId, gameNow);
        governmentFormed[countryId] = true;
        const completedTurn = currentTurn ?? recentElection.endTurn;
        if (
          isSnap &&
          typeof recentElection.startTurn === "number" &&
          Number.isSafeInteger(recentElection.startTurn) &&
          recentElection.startTurn >= 0 &&
          typeof completedTurn === "number" &&
          Number.isSafeInteger(completedTurn) &&
          completedTurn > 0
        ) {
          completedSnaps.push({
            countryId,
            startTurn: recentElection.startTurn,
            turn: completedTurn,
          });
        }
      }
    });
    completedSnaps.sort(
      (a, b) =>
        countryIds.findIndex((id) => id === a.countryId) -
        countryIds.findIndex((id) => id === b.countryId)
    );
  }
  return { governmentFormed, completedSnaps };
}

/**
 * Runs government vote phases for ALL parliamentary countries.
 *
 * For each country: seat updates → vote resolution → NPP auto-aye.
 * Sequential within each country (seat data must be current before vote resolution).
 */
export async function runParliamentaryGovernmentPhases(
  gameNow: Date,
  currentTurn: number
): Promise<void> {
  const db = await getDb();
  const preset = await getGameStatePreset(db);
  // Registered only: getParliamentaryCountryIds filters the STATIC list by
  // config, so a dissolved country would otherwise keep receiving seat sync,
  // confidence processing and NPP PM appointment every turn (ghost government).
  // Background countries are skipped for the same reason: no government is simulated.
  const registered = new Set(await getFullSimulationCountryIds(db));
  const parliamentaryCountries = getParliamentaryCountryIds(preset).filter((id) =>
    registered.has(id)
  );

  await runInLanes(parliamentaryCountries, 8, async (countryId) => {
    try {
      await runParliamentaryCountry(db, countryId, gameNow, currentTurn, preset);
    } catch (error) {
      console.error(
        `[countryPhases] parliamentary phases failed for ${countryId}: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
    }
  });
}

async function runParliamentaryCountry(
  db: Awaited<ReturnType<typeof getDb>>,
  countryId: CountryId,
  gameNow: Date,
  currentTurn: number,
  preset?: string
): Promise<void> {
  {
    // Some countries have custom seat update wrappers (e.g. UK legacy seed fallback)
    const seatUpdateOverride = SEAT_UPDATE_OVERRIDES[countryId];
    if (seatUpdateOverride) {
      await seatUpdateOverride(currentTurn);
    } else {
      await updateParliamentaryGovernmentSeats(db, countryId, preset);
    }

    await processParliamentaryGovernmentVotes(db, countryId, gameNow, currentTurn);
    await processParliamentaryNPPAutoAye(db, countryId, gameNow, currentTurn);

    // SP3: in disabled/econ-only countries no player can be nominated PM, so
    // formation stalls "pending" forever. Autoseat the largest party's NPP
    // leader. No-op unless isNppAutonomyActive (never fires where players are
    // enabled) and a player vote hasn't already formed a government this turn.
    await syncCoalitionRefusals(db, countryId, preset);
    await appointNppPrimeMinister(db, countryId, currentTurn, gameNow, preset);

    // Reflect the formed government's party onto countryState.rulingPartyId
    // (informational for non-OPS; was never wired, leaving it null for ~21/23
    // countries). Idempotent + skips one-party states.
    await syncRulingPartyIdFromFormedGovernment(db, countryId);
  }
}

/**
 * Runs the PM vacancy deadline watcher.
 *
 * Must run AFTER runParliamentaryGovernmentPhases so any PM seated this
 * turn has their deadline cleared before the watcher fires.
 */
export async function runParliamentaryVacancyWatcher(
  gameNow: Date,
  currentTurn: number
): Promise<void> {
  await processPMVacancyDeadlines(gameNow, currentTurn);
}
