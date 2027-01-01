/**
 * Party leaders can whip members of each active voting chamber.
 * buildBillWhipPanelData follows the installed constitution, including appointed
 * Council members and both chambers of a concurrent vote.
 */
import { loadRuntimeCountryOffices } from "@/lib/countries/runtimeOffices";
import { getVotingUpperChamberKey } from "@/lib/countries/rules/officeLayout";
import type { Db, ObjectId } from "mongodb";
import { type CountryId } from "@/lib/constants/countries";
import { findPartyBySequentialId, getPartyIdString } from "@/lib/db/partyLookup";
import type { BillWhip } from "@/lib/db/types/billWhip";
import type { Bill } from "@/lib/db/types/legislation";
import type { PoliticalParty } from "@/lib/db/types/party";
import { getPartyHex } from "@/lib/utils/politics";
import { getOfficeTypeForChamber } from "@/lib/legislature/chamberOfficeType";
import { getChamberLeaderRole } from "@/lib/partyWhips/constraints";
import { resolveWhipIssuerRole } from "@/lib/partyWhips/issuerRole";
import { getBillWhipWindowStart } from "@/lib/congress/billWhipPhase";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { billWhipsCollection } from "@/lib/db/repositories/billWhips";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { legislationTypesCollection } from "@/lib/db/repositories/legislationTypes";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { nppRelationshipsCollection } from "@/lib/db/repositories/nppRelationships";
import { stateDemographicsCollection } from "@/lib/db/repositories/stateDemographics";
import { nppAutonomyAtLeast } from "@/lib/nppAutonomy/featureFlag";
import { NPP_ENGINE_LEVEL } from "@/lib/nppAutonomy/engineVersion";
import { computeCrossPressureForces } from "@/lib/turn/npp/crossPressure";
import { calculateNppWhipSuccessChance } from "@/lib/partyWhips/whipSuccess";
import {
  buildPartyWingProfiles,
  nppWingDivergence,
  PARTY_WING_DIVERGENCE_THRESHOLD,
} from "@/lib/nppAutonomy/v7/rules/partyWings";
import {
  computeWhipTrustContext,
  V7_WHIP_MIN_SUCCESS_CHANCE,
} from "@/lib/nppAutonomy/v7/rules/whipperTrust";

export { resolveWhipIssuerRole };

export interface BillWhipNppOutlook {
  nppCount: number;
  wingDivergentCount: number;
  forLikely: number;
  forResistant: number;
  againstLikely: number;
  againstResistant: number;
  topForReason: string | null;
  topAgainstReason: string | null;
}

export interface BillWhipSummary {
  existingWhips: Array<{
    direction: string;
    attemptNumber: number;
    issuedByRole?: string;
    amendmentRevision?: number;
  }>;
  canWhip: boolean;
}

export interface BillWhipPanelChamber {
  chamberKey: string;
  chamberLabel: string;
  playerWhip: BillWhipSummary;
  nppWhip: BillWhipSummary;
  nppWhipOutlook?: BillWhipNppOutlook;
}

export interface BillWhipPanelData {
  party: {
    id: string;
    name: string;
    color: string;
  };
  chambers: BillWhipPanelChamber[];
}

interface BillWhipViewerContext {
  characterId: ObjectId | null;
  partyId: string | null;
  /** The viewer's own character country. Party sequentialIds collide across
   *  countries, so the panel must only render when this matches the bill's
   *  country — otherwise a foreign viewer's party resolves to an unrelated
   *  same-seqId party in the bill's country. */
  viewerCountryId: CountryId | null;
  isAdmin: boolean;
}

const ACTIONABLE_BILL_STATUSES = new Set([
  "active",
  "active_other",
  // Both chambers are whippable. Whip writers must route per member first, or
  // votes land in the wrong chamber's tally and the bill can pass wrongly.
  "active_both",
  "veto_override",
  "override_shugiin",
]);

function buildSummary(
  whips: BillWhip[],
  maxAttempts: number,
  party: Pick<PoliticalParty, "chairId" | "viceChairId">
): BillWhipSummary {
  const existingWhips = whips
    .map((whip) => ({
      direction: whip.direction,
      attemptNumber: whip.attemptNumber,
      issuedByRole: resolveWhipIssuerRole(whip, party),
      ...(whip.amendmentRevision !== undefined
        ? { amendmentRevision: whip.amendmentRevision }
        : {}),
    }))
    .sort((left, right) => left.attemptNumber - right.attemptNumber);

  return {
    existingWhips,
    canWhip: existingWhips.length < maxAttempts,
  };
}

export async function buildBillWhipPanelData(
  db: Db,
  bill: Bill,
  countryId: CountryId,
  viewer: BillWhipViewerContext
): Promise<BillWhipPanelData | null> {
  if (!ACTIONABLE_BILL_STATUSES.has(bill.status)) return null;
  if (!viewer.characterId || !viewer.partyId) return null;
  // Cross-country guard: only whip on bills in your own country's legislature.
  // (Foreign viewers' party sequentialIds collide with bill-country parties.)
  if (viewer.viewerCountryId !== countryId) return null;

  const party = await findPartyBySequentialId(db, viewer.partyId, countryId);
  if (!party) return null;

  const { config } = await loadRuntimeCountryOffices(db, countryId);
  const chamberOptions = [
    config.legislature.lowerChamber,
    ...(getVotingUpperChamberKey(config) && config.legislature.upperChamber
      ? [config.legislature.upperChamber]
      : []),
  ];
  const activeChambers =
    // Both of these run both chambers at once, so `currentChamber` — a display
    // default on a concurrent bill — would hide the upper house entirely: its
    // whips would fail the leader gate below and its members would never be
    // listed, even though the whip routes accept votes from them.
    bill.status === "veto_override" || bill.status === "active_both"
      ? chamberOptions.map((chamber) => chamber.key)
      : chamberOptions
          .filter((chamber) => chamber.key === bill.currentChamber)
          .map((chamber) => chamber.key);

  if (activeChambers.length === 0) return null;

  const partyIdStr = getPartyIdString(party);

  // Access gate. Party Chair/Vice-Chair and admins can always whip. Chamber
  // leaders (Speaker / Floor Leader / Whip) can whip in the chamber(s) they lead.
  // The backend whip route authorizes them, but this panel only rendered for
  // party officers, so whip officers could never reach the UI.
  const isChair = party.chairId?.equals(viewer.characterId);
  const isViceChair = party.viceChairId?.equals(viewer.characterId);
  if (!viewer.isAdmin && !isChair && !isViceChair) {
    let isChamberLeader = false;
    for (const chamber of activeChambers) {
      if (await getChamberLeaderRole(db, viewer.characterId, chamber, partyIdStr)) {
        isChamberLeader = true;
        break;
      }
    }
    if (!isChamberLeader) return null;
  }
  // Resolve each chamber key to the office type its members are stored under
  // (CN: "npc" → "npcDelegate"; identity elsewhere). Querying the raw chamber
  // key matched no CN delegates, so the CN bill whip panel never rendered.
  const officeTypeByChamberKey = new Map(
    activeChambers.map((key) => [key, getOfficeTypeForChamber(countryId, key, undefined, config)])
  );
  const officials = await electedOfficialsCollection(db)
    .find({
      // Country-scoped: party sequentialIds collide across countries and some
      // office types (e.g. "senate") are shared between countries.
      countryId,
      party: partyIdStr,
      officeType: { $in: [...officeTypeByChamberKey.values()] },
    })
    .project<{ officeType: string; nppId?: ObjectId | null }>({ officeType: 1, nppId: 1 })
    .toArray();

  // Map matched office types back to their chamber keys so the chamber filter
  // below (which compares chamber.key) works for CN too.
  const partyMemberOfficeTypes = new Set(officials.map((official) => official.officeType));
  const chambersWithPartyMembers = new Set(
    activeChambers.filter((key) => partyMemberOfficeTypes.has(officeTypeByChamberKey.get(key)!))
  );
  if (chambersWithPartyMembers.size === 0) return null;

  const whipWindowStart = getBillWhipWindowStart(bill);
  const whips = await billWhipsCollection(db)
    .find({
      targetType: "bill",
      targetId: bill._id,
      partyId: partyIdStr,
      issuedBy: "nationalParty",
      chamber: { $in: activeChambers },
      ...(whipWindowStart ? { createdAt: { $gte: whipWindowStart } } : {}),
    })
    .toArray();

  const outlookByChamber = await buildV7ChamberWhipOutlooks({
    db,
    bill,
    countryId,
    partyIdStr,
    viewerCharacterId: viewer.characterId,
    officials,
    officeTypeByChamberKey,
    chambers: chamberOptions.filter(
      (chamber) => activeChambers.includes(chamber.key) && chambersWithPartyMembers.has(chamber.key)
    ),
  });

  const chambers = chamberOptions
    .filter(
      (chamber) => activeChambers.includes(chamber.key) && chambersWithPartyMembers.has(chamber.key)
    )
    .map((chamber) => {
      const chamberWhips = whips.filter((whip) => whip.chamber === chamber.key);
      const outlook = outlookByChamber.get(chamber.key);
      return {
        chamberKey: chamber.key,
        chamberLabel: chamber.shortName,
        playerWhip: buildSummary(
          chamberWhips.filter((whip) => whip.audience === "character" && whip.mode === "soft"),
          1,
          party
        ),
        nppWhip: buildSummary(
          chamberWhips.filter((whip) => whip.audience !== "character"),
          2,
          party
        ),
        ...(outlook ? { nppWhipOutlook: outlook } : {}),
      };
    });

  if (chambers.length === 0) return null;

  return {
    party: {
      id: partyIdStr,
      name: party.name,
      color: getPartyHex(partyIdStr, party.color),
    },
    chambers,
  };
}

async function buildV7ChamberWhipOutlooks(args: {
  db: Db;
  bill: Bill;
  countryId: CountryId;
  partyIdStr: string;
  viewerCharacterId: ObjectId;
  officials: Array<{ officeType: string; nppId?: ObjectId | null }>;
  officeTypeByChamberKey: Map<string, string>;
  chambers: Array<{ key: string }>;
}): Promise<Map<string, BillWhipNppOutlook>> {
  const result = new Map<string, BillWhipNppOutlook>();
  const nppIds = [
    ...new Map(
      args.officials
        .filter((o): o is { officeType: string; nppId: ObjectId } => !!o.nppId)
        .map((o) => [o.nppId.toString(), o.nppId])
    ).values(),
  ];
  if (nppIds.length === 0 || !gameStateCollection(args.db)) return result;

  const isV7 = await nppAutonomyAtLeast(args.db, args.countryId, NPP_ENGINE_LEVEL);
  if (!isV7) return result;

  const [nppDocs, relDocs, legType, gameStateDoc, gameConfigDoc] = await Promise.all([
    nppsCollection(args.db)
      .find(
        { _id: { $in: nppIds }, retiredAt: null },
        {
          projection: {
            _id: 1,
            name: 1,
            party: 1,
            homeState: 1,
            policies: 1,
            personality: 1,
            politicalMemory: 1,
          },
        }
      )
      .toArray(),
    nppRelationshipsCollection(args.db)
      .find(
        { characterId: args.viewerCharacterId, nppId: { $in: nppIds } },
        { projection: { nppId: 1, relationshipScore: 1 } }
      )
      .toArray(),
    args.bill.legislationTypeId
      ? legislationTypesCollection(args.db).findOne({ _id: args.bill.legislationTypeId })
      : Promise.resolve(null),
    gameStateCollection(args.db).findOne(
      { _id: "current" },
      { projection: { currentTurn: 1, preset: 1 } }
    ),
    gameConfigCollection(args.db).findOne(
      { _id: "default" },
      { projection: { districtPressureEnabled: 1 } }
    ),
  ]);

  if (nppDocs.length === 0) return result;

  const stateIds = [...new Set(nppDocs.map((n) => n.homeState).filter(Boolean))];
  const demoDocs = stateIds.length
    ? await stateDemographicsCollection(args.db)
        .find({ _id: { $in: stateIds } })
        .toArray()
    : [];
  const demoByState = new Map(demoDocs.map((d) => [d._id, d]));
  const nppById = new Map(nppDocs.map((n) => [n._id.toString(), n]));
  const relByNpp = new Map(relDocs.map((r) => [r.nppId.toString(), r.relationshipScore ?? 0]));
  const wingProfile = buildPartyWingProfiles(nppDocs).get(args.partyIdStr);
  const currentTurn = gameStateDoc?.currentTurn ?? 0;
  const preset = gameStateDoc?.preset;
  const districtPressureEnabled = gameConfigDoc?.districtPressureEnabled !== false;
  const viewerIdStr = args.viewerCharacterId.toString();

  for (const chamber of args.chambers) {
    const officeType = args.officeTypeByChamberKey.get(chamber.key);
    if (!officeType) continue;
    const seen = new Set<string>();
    const chamberNpps = [];
    for (const o of args.officials) {
      if (o.officeType !== officeType || !o.nppId) continue;
      const idStr = o.nppId.toString();
      if (seen.has(idStr)) continue;
      seen.add(idStr);
      const npp = nppById.get(idStr);
      if (npp) chamberNpps.push(npp);
    }
    if (chamberNpps.length === 0) continue;

    let wingDivergentCount = 0;
    let forLikely = 0;
    let forResistant = 0;
    let againstLikely = 0;
    let againstResistant = 0;
    const forReasons = new Map<string, number>();
    const againstReasons = new Map<string, number>();

    for (const npp of chamberNpps) {
      const wingDist = nppWingDivergence(npp, wingProfile);
      if (wingDist >= PARTY_WING_DIVERGENCE_THRESHOLD) wingDivergentCount++;

      const { forces } = computeCrossPressureForces(npp, args.bill, {
        legislationType: legType,
        homeStateDemographics: demoByState.get(npp.homeState) ?? null,
        preset,
        districtPressureEnabled,
        whips: { partyWhip: null, caucusWhip: null },
      });
      const relScore = relByNpp.get(npp._id.toString()) ?? 0;

      for (const dir of ["for", "against"] as const) {
        const trust = computeWhipTrustContext({
          npp,
          whipDirection: dir,
          ideologyForce: forces.ideology,
          districtForce: forces.district,
          whipperRelationshipScore: relScore,
          whipperCharacterId: viewerIdStr,
          currentTurn,
          wingDivergence: wingDist,
        });
        const { finalChance } = calculateNppWhipSuccessChance(npp, "hard", 0, {
          trustAdjustment: trust.immediateWhipAdjustment,
          minChance: V7_WHIP_MIN_SUCCESS_CHANCE,
        });
        if (dir === "for") {
          if (finalChance >= 60) forLikely++;
          else forResistant++;
          if (trust.reason) forReasons.set(trust.reason, (forReasons.get(trust.reason) ?? 0) + 1);
        } else {
          if (finalChance >= 60) againstLikely++;
          else againstResistant++;
          if (trust.reason) {
            againstReasons.set(trust.reason, (againstReasons.get(trust.reason) ?? 0) + 1);
          }
        }
      }
    }

    const pickTop = (counts: Map<string, number>): string | null => {
      let best: string | null = null;
      let bestCount = 0;
      for (const [reason, count] of counts) {
        if (count > bestCount) {
          best = reason;
          bestCount = count;
        }
      }
      return best;
    };

    result.set(chamber.key, {
      nppCount: chamberNpps.length,
      wingDivergentCount,
      forLikely,
      forResistant,
      againstLikely,
      againstResistant,
      topForReason: pickTop(forReasons),
      topAgainstReason: pickTop(againstReasons),
    });
  }

  return result;
}
