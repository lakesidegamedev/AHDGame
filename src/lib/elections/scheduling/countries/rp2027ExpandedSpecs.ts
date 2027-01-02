import type { CountryId } from "@/lib/constants/countries";
import { withCampaignRules } from "@/lib/campaignTargeting/rules";
import { electionsCollection } from "@/lib/db/repositories/elections";
import type { Election } from "@/lib/db/types/election";
import { getDb } from "@/lib/mongodb";
import { defineChamberSpec } from "../chamberSpec";
import { ensureChamberElections } from "../chamberSpawner";
import { buildCanonicalSpawn, getCurrentTurnAndCtx, justResolvedInSameTurn } from "../engine";
import { countryElectionsLive } from "../shared";

/** Mexico Chamber of Deputies: 3-year cycle (144 turns). */
export const MX_DEPUTIES_SPEC = defineChamberSpec({
  chamberId: "mxDeputies",
  countryId: "MX",
  electionType: "mxDeputies",
  constituencies: "regions",
  seats: { kind: "stateField", field: "houseDistricts", missing: "throw" },
  electoralSystem: "list",
  cycle: { anchor: "mxDeputies", periodHours: 144 },
  gate: "countryLive",
  lateJoiners: "ownCycle",
  openPrimaryImmediately: true,
  byElections: "none",
  snap: "none",
  healLiveSeats: true,
});

/** Mexico Senate of the Republic: 6-year cycle (288 turns). */
export const MX_SENATE_SPEC = defineChamberSpec({
  chamberId: "mxSenate",
  countryId: "MX",
  electionType: "mxSenate",
  constituencies: "regions",
  seats: { kind: "stateField", field: "stateSenateSeats", enforce: "positive", missing: "throw" },
  electoralSystem: "list",
  cycle: { anchor: "mxSenate", periodHours: 288 },
  gate: "countryLive",
  lateJoiners: "ownCycle",
  openPrimaryImmediately: true,
  byElections: "none",
  snap: "none",
  healLiveSeats: true,
});

/** South Africa National Assembly: 5-year PR cycle (240 turns). */
export const ZA_NATIONAL_ASSEMBLY_SPEC = defineChamberSpec({
  chamberId: "zaNationalAssembly",
  countryId: "ZA",
  electionType: "zaNationalAssembly",
  constituencies: "regions",
  seats: { kind: "stateField", field: "houseDistricts", missing: "throw" },
  electoralSystem: "list",
  cycle: { anchor: "zaNationalAssembly", periodHours: 240 },
  gate: "countryLive",
  lateJoiners: "ownCycle",
  openPrimaryImmediately: true,
  byElections: "none",
  snap: "shiftsCycle",
  healLiveSeats: false,
});

/** Argentina Chamber of Deputies: 4-year cycle (192 turns). */
export const AR_DEPUTIES_SPEC = defineChamberSpec({
  chamberId: "arDeputies",
  countryId: "AR",
  electionType: "arDeputies",
  constituencies: "regions",
  seats: { kind: "stateField", field: "houseDistricts", missing: "throw" },
  electoralSystem: "list",
  cycle: { anchor: "arDeputies", periodHours: 192 },
  gate: "countryLive",
  lateJoiners: "ownCycle",
  openPrimaryImmediately: true,
  byElections: "none",
  snap: "none",
  healLiveSeats: true,
});

/** Argentina Senate of the Nation: 6-year cycle (288 turns). */
export const AR_SENATE_SPEC = defineChamberSpec({
  chamberId: "arSenate",
  countryId: "AR",
  electionType: "arSenate",
  constituencies: "regions",
  seats: { kind: "stateField", field: "stateSenateSeats", enforce: "positive", missing: "throw" },
  electoralSystem: "list",
  cycle: { anchor: "arSenate", periodHours: 288 },
  gate: "countryLive",
  lateJoiners: "ownCycle",
  openPrimaryImmediately: true,
  byElections: "none",
  snap: "none",
  healLiveSeats: true,
});

/** India Lok Sabha: 5-year cycle (240 turns). */
export const IN_LOK_SABHA_SPEC = defineChamberSpec({
  chamberId: "lokSabha",
  countryId: "IN",
  electionType: "lokSabha",
  constituencies: "regions",
  seats: { kind: "stateField", field: "houseDistricts", missing: "throw" },
  electoralSystem: "plurality",
  cycle: { anchor: "inLokSabha", periodHours: 240 },
  gate: "countryLive",
  lateJoiners: "ownCycle",
  openPrimaryImmediately: true,
  byElections: "none",
  snap: "shiftsCycle",
  healLiveSeats: false,
});

/** India Rajya Sabha: 6-year cycle (288 turns). */
export const IN_RAJYA_SABHA_SPEC = defineChamberSpec({
  chamberId: "rajyaSabha",
  countryId: "IN",
  electionType: "rajyaSabha",
  constituencies: "regions",
  seats: { kind: "stateField", field: "stateSenateSeats", enforce: "positive", missing: "throw" },
  electoralSystem: "list",
  cycle: { anchor: "inRajyaSabha", periodHours: 288 },
  gate: "countryLive",
  lateJoiners: "ownCycle",
  openPrimaryImmediately: true,
  byElections: "none",
  snap: "none",
  healLiveSeats: true,
});

/** Australia House of Representatives: 3-year cycle (144 turns). */
export const AU_HOUSE_SPEC = defineChamberSpec({
  chamberId: "auHouse",
  countryId: "AU",
  electionType: "auHouse",
  constituencies: "regions",
  seats: { kind: "stateField", field: "houseDistricts", missing: "throw" },
  electoralSystem: "plurality",
  cycle: { anchor: "auHouse", periodHours: 144 },
  gate: "countryLive",
  lateJoiners: "ownCycle",
  openPrimaryImmediately: true,
  byElections: "none",
  snap: "shiftsCycle",
  healLiveSeats: false,
});

/** Australia Senate: 6-year cycle (288 turns). */
export const AU_SENATE_SPEC = defineChamberSpec({
  chamberId: "auSenate",
  countryId: "AU",
  electionType: "auSenate",
  constituencies: "regions",
  seats: { kind: "stateField", field: "stateSenateSeats", enforce: "positive", missing: "throw" },
  electoralSystem: "list",
  cycle: { anchor: "auSenate", periodHours: 288 },
  gate: "countryLive",
  lateJoiners: "ownCycle",
  openPrimaryImmediately: true,
  byElections: "none",
  snap: "none",
  healLiveSeats: true,
});

/** South Korea National Assembly: 4-year cycle (192 turns). */
export const KR_NATIONAL_ASSEMBLY_SPEC = defineChamberSpec({
  chamberId: "krNationalAssembly",
  countryId: "KR",
  electionType: "krNationalAssembly",
  constituencies: "regions",
  seats: { kind: "stateField", field: "houseDistricts", missing: "throw" },
  electoralSystem: "list",
  cycle: { anchor: "krNationalAssembly", periodHours: 192 },
  gate: "countryLive",
  lateJoiners: "ownCycle",
  openPrimaryImmediately: true,
  byElections: "none",
  snap: "none",
  healLiveSeats: true,
});

/** Taiwan Legislative Yuan: 4-year cycle (192 turns). */
export const TW_LEGISLATIVE_YUAN_SPEC = defineChamberSpec({
  chamberId: "legislativeYuan",
  countryId: "TW",
  electionType: "legislativeYuan",
  constituencies: "regions",
  seats: { kind: "stateField", field: "houseDistricts", missing: "throw" },
  electoralSystem: "list",
  cycle: { anchor: "twLegislativeYuan", periodHours: 192 },
  gate: "countryLive",
  lateJoiners: "ownCycle",
  openPrimaryImmediately: true,
  byElections: "none",
  snap: "shiftsCycle",
  healLiveSeats: false,
});

/** Saudi Arabia Majlis al-Shura: 4-year cycle (192 turns). */
export const SA_MAJLIS_AL_SHURA_SPEC = defineChamberSpec({
  chamberId: "majlisAlShura",
  countryId: "SA",
  electionType: "majlisAlShura",
  constituencies: "regions",
  seats: { kind: "stateField", field: "houseDistricts", missing: "throw" },
  electoralSystem: "plurality",
  cycle: { anchor: "saMajlisAlShura", periodHours: 192 },
  gate: "countryLive",
  lateJoiners: "ownCycle",
  openPrimaryImmediately: true,
  byElections: "none",
  snap: "none",
  healLiveSeats: true,
});

/** Iran Islamic Consultative Assembly (Majlis): 4-year cycle (192 turns). */
export const IR_MAJLIS_SPEC = defineChamberSpec({
  chamberId: "irMajlis",
  countryId: "IR",
  electionType: "irMajlis",
  constituencies: "regions",
  seats: { kind: "stateField", field: "houseDistricts", missing: "throw" },
  electoralSystem: "plurality",
  cycle: { anchor: "irMajlis", periodHours: 192 },
  gate: "countryLive",
  lateJoiners: "ownCycle",
  openPrimaryImmediately: true,
  byElections: "none",
  snap: "none",
  healLiveSeats: true,
});

export const RP_2027_EXPANDED_CHAMBER_SPECS = [
  MX_DEPUTIES_SPEC,
  MX_SENATE_SPEC,
  ZA_NATIONAL_ASSEMBLY_SPEC,
  AR_DEPUTIES_SPEC,
  AR_SENATE_SPEC,
  IN_LOK_SABHA_SPEC,
  IN_RAJYA_SABHA_SPEC,
  AU_HOUSE_SPEC,
  AU_SENATE_SPEC,
  KR_NATIONAL_ASSEMBLY_SPEC,
  TW_LEGISLATIVE_YUAN_SPEC,
  SA_MAJLIS_AL_SHURA_SPEC,
  IR_MAJLIS_SPEC,
] as const;

async function ensureNationalPresidentElectionForCountry(
  countryId: CountryId,
  now: Date,
  inFlightTurn?: number
): Promise<void> {
  const db = await getDb();
  if (!(await countryElectionsLive(db, countryId))) return;
  const { loadRuntimeCountryOffices } = await import("@/lib/countries/runtimeOffices");
  const { headOfStateOfficeType } = await loadRuntimeCountryOffices(db, countryId);
  if (headOfStateOfficeType !== "president") return;

  const { currentTurn: persistedTurn, ctx } = await getCurrentTurnAndCtx(db);
  const currentTurn = inFlightTurn ?? persistedTurn;
  const races = electionsCollection<Election>(db);
  if (
    await races.findOne({
      countryId,
      electionType: "president",
      status: { $in: ["active", "upcoming", "completed"] },
    })
  ) {
    return;
  }
  const prev = await races.findOne(
    { countryId, electionType: "president", status: "resolved" },
    { sort: { endTurn: -1 } }
  );
  if (justResolvedInSameTurn(prev ?? undefined, now, currentTurn)) return;

  const doc = buildCanonicalSpawn({
    electionType: "president",
    countryId,
    state: countryId,
    prev: prev ?? undefined,
    currentTurn,
    now,
    fallbackTotalSeats: 1,
    ctx,
    openPrimaryImmediately: true,
  });
  if (!doc) return;

  await races.updateOne(
    { countryId, electionType: "president", cycle: doc.cycle },
    { $setOnInsert: withCampaignRules(doc) },
    { upsert: true }
  );
}

/** MX Chamber of Deputies spawner (3-year cycle, 144 turns). */
export async function ensureMXDeputiesElections(now: Date, inFlightTurn?: number): Promise<void> {
  await ensureChamberElections(MX_DEPUTIES_SPEC, now, inFlightTurn);
}

/** MX Senate of the Republic spawner (6-year cycle, 288 turns). */
export async function ensureMXSenateElections(now: Date, inFlightTurn?: number): Promise<void> {
  await ensureChamberElections(MX_SENATE_SPEC, now, inFlightTurn);
}

/** MX direct presidential election spawner (6-year cycle, 288 turns). */
export async function ensureMXPresidentialElection(
  now: Date,
  inFlightTurn?: number
): Promise<void> {
  await ensureNationalPresidentElectionForCountry("MX", now, inFlightTurn);
}

/** ZA National Assembly spawner (5-year cycle, 240 turns). */
export async function ensureZANationalAssemblyElections(
  now: Date,
  inFlightTurn?: number
): Promise<void> {
  await ensureChamberElections(ZA_NATIONAL_ASSEMBLY_SPEC, now, inFlightTurn);
}

/** AR Chamber of Deputies spawner (4-year cycle, 192 turns). */
export async function ensureARDeputiesElections(now: Date, inFlightTurn?: number): Promise<void> {
  await ensureChamberElections(AR_DEPUTIES_SPEC, now, inFlightTurn);
}

/** AR Senate of the Nation spawner (6-year cycle, 288 turns). */
export async function ensureARSenateElections(now: Date, inFlightTurn?: number): Promise<void> {
  await ensureChamberElections(AR_SENATE_SPEC, now, inFlightTurn);
}

/** AR direct presidential election spawner (4-year cycle, 192 turns). */
export async function ensureARPresidentialElection(
  now: Date,
  inFlightTurn?: number
): Promise<void> {
  await ensureNationalPresidentElectionForCountry("AR", now, inFlightTurn);
}

/** IN Lok Sabha spawner (5-year cycle, 240 turns). */
export async function ensureINLokSabhaElections(now: Date, inFlightTurn?: number): Promise<void> {
  await ensureChamberElections(IN_LOK_SABHA_SPEC, now, inFlightTurn);
}

/** IN Rajya Sabha spawner (6-year cycle, 288 turns). */
export async function ensureINRajyaSabhaElections(now: Date, inFlightTurn?: number): Promise<void> {
  await ensureChamberElections(IN_RAJYA_SABHA_SPEC, now, inFlightTurn);
}

/** AU House of Representatives spawner (3-year cycle, 144 turns). */
export async function ensureAUHouseElections(now: Date, inFlightTurn?: number): Promise<void> {
  await ensureChamberElections(AU_HOUSE_SPEC, now, inFlightTurn);
}

/** AU Senate spawner (6-year cycle, 288 turns). */
export async function ensureAUSenateElections(now: Date, inFlightTurn?: number): Promise<void> {
  await ensureChamberElections(AU_SENATE_SPEC, now, inFlightTurn);
}

/** KR National Assembly spawner (4-year cycle, 192 turns). */
export async function ensureKRNationalAssemblyElections(
  now: Date,
  inFlightTurn?: number
): Promise<void> {
  await ensureChamberElections(KR_NATIONAL_ASSEMBLY_SPEC, now, inFlightTurn);
}

/** KR direct presidential election spawner (5-year cycle, 240 turns). */
export async function ensureKRPresidentialElection(
  now: Date,
  inFlightTurn?: number
): Promise<void> {
  await ensureNationalPresidentElectionForCountry("KR", now, inFlightTurn);
}

/** TW Legislative Yuan spawner (4-year cycle, 192 turns). */
export async function ensureTWLegislativeYuanElections(
  now: Date,
  inFlightTurn?: number
): Promise<void> {
  await ensureChamberElections(TW_LEGISLATIVE_YUAN_SPEC, now, inFlightTurn);
}

/** TW direct presidential election spawner (4-year cycle, 192 turns). */
export async function ensureTWPresidentialElection(
  now: Date,
  inFlightTurn?: number
): Promise<void> {
  await ensureNationalPresidentElectionForCountry("TW", now, inFlightTurn);
}

/** SA Majlis al-Shura spawner (4-year cycle, 192 turns). */
export async function ensureSAMajlisAlShuraElections(
  now: Date,
  inFlightTurn?: number
): Promise<void> {
  await ensureChamberElections(SA_MAJLIS_AL_SHURA_SPEC, now, inFlightTurn);
}

/** IR Majlis spawner (4-year cycle, 192 turns). */
export async function ensureIRMajlisElections(now: Date, inFlightTurn?: number): Promise<void> {
  await ensureChamberElections(IR_MAJLIS_SPEC, now, inFlightTurn);
}

/** IR direct presidential election spawner (4-year cycle, 192 turns). */
export async function ensureIRPresidentialElection(
  now: Date,
  inFlightTurn?: number
): Promise<void> {
  await ensureNationalPresidentElectionForCountry("IR", now, inFlightTurn);
}

/** TR direct presidential election spawner (5-year cycle, 240 turns, 2027-default only). */
export async function ensureTRPresidentialElection(
  now: Date,
  inFlightTurn?: number
): Promise<void> {
  await ensureNationalPresidentElectionForCountry("TR", now, inFlightTurn);
}

/** RO direct presidential election spawner (5-year cycle, 240 turns, 2027-default only). */
export async function ensureROPresidentialElection(
  now: Date,
  inFlightTurn?: number
): Promise<void> {
  await ensureNationalPresidentElectionForCountry("RO", now, inFlightTurn);
}
