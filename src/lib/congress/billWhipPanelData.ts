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
import type { ElectedOfficial } from "@/lib/db/types/officials";
import type { PoliticalParty } from "@/lib/db/types/party";
import { getPartyHex } from "@/lib/utils/politics";
import { getOfficeTypeForChamber } from "@/lib/legislature/chamberOfficeType";
import { getChamberLeaderRole } from "@/lib/partyWhips/constraints";
import { resolveWhipIssuerRole } from "@/lib/partyWhips/issuerRole";
import { getBillWhipWindowStart } from "@/lib/congress/billWhipPhase";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { billWhipsCollection } from "@/lib/db/repositories/billWhips";

export { resolveWhipIssuerRole };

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
    .project({ officeType: 1 })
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

  const chambers = chamberOptions
    .filter(
      (chamber) => activeChambers.includes(chamber.key) && chambersWithPartyMembers.has(chamber.key)
    )
    .map((chamber) => {
      const chamberWhips = whips.filter((whip) => whip.chamber === chamber.key);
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
