import { insertOpenBill } from "@/lib/legislature/commands/insertOpenBill";
/**
 * Create the parliamentary consent bills for a passed NI reunification
 * referendum:
 *   - a Westminster (Commons) bill for the UK to RELEASE Northern Ireland, and
 *   - a Dáil bill for Ireland to ADMIT Northern Ireland.
 *
 * Both are real, procedural (provision-less) national bills voted on through the
 * normal bill lifecycle. Ireland's bill is required only when Ireland is already
 * open to players. A dormant Ireland must not block the player-run UK process.
 */
import { getNationalDocId } from "@/lib/constants/nationalScope";
import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import type { Bill } from "@/lib/db/types/legislation";
import type { Referendum } from "@/lib/db/types/referendum";
import { getCountryConfig, type CountryId } from "@/lib/constants/countries";
import { CONVERSION_WINDOW_TURNS } from "@/lib/constants/referendum";
import { isCountryEnabledForPlayers } from "@/lib/countryAccess";
import { independenceCopy } from "./rules/sovereigntyRegions";

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Display-only votingEndsAt offset; turn-based resolution uses votingEndsOnTurn. */
const APPROX_TURN_MS = 3_600_000;

async function createConsentBill(
  db: Db,
  args: {
    countryId: CountryId;
    title: string;
    summary: string;
    sponsorName: string;
    currentTurn: number;
    category?: string;
    ref: Referendum;
  }
): Promise<ObjectId> {
  const now = new Date();
  const chamberKey = getCountryConfig(args.countryId).legislature.lowerChamber.key;
  const billId = new ObjectId();
  const bill = {
    _id: billId,
    countryId: args.countryId,
    stateId: getNationalDocId(args.countryId) ?? `${args.countryId.toLowerCase()}_national`,
    title: args.title,
    summary: args.summary,
    originChamber: chamberKey,
    currentChamber: chamberKey,
    sponsorId: null,
    sponsorName: args.sponsorName,
    adminProposed: true,
    status: "active",
    votesFor: 0,
    votesAgainst: 0,
    votesAbstain: 0,
    votes: {},
    category: args.category ?? "reunification",
    provisions: [],
    referendumConsent: {
      regionId: args.ref.regionId,
      yesShare: args.ref.result?.finalYesShare ?? args.ref.yesShare,
      partyPositions: (args.countryId === args.ref.countryId
        ? (args.ref.partyPositions ?? [])
        : []
      ).map(({ partyId, side }) => ({
        partyId,
        side,
      })),
      ...(args.ref.exitNegotiation?.status === "agreed"
        ? {
            negotiatedTermsRevision: args.ref.exitNegotiation.revision,
            termsSnapshot: args.ref.exitNegotiation.terms,
          }
        : {}),
    },
    proposedAt: now,
    votingStartedAt: now,
    votingEndsAt: new Date(now.getTime() + CONVERSION_WINDOW_TURNS * APPROX_TURN_MS),
    votingEndsOnTurn: args.currentTurn + CONVERSION_WINDOW_TURNS,
    createdAt: now,
    updatedAt: now,
  } as unknown as Bill;
  await insertOpenBill(db, bill);
  return billId;
}

export async function createReunificationConsentBills(
  db: Db,
  ref: Referendum,
  currentTurn: number
): Promise<{ westminsterBillId: ObjectId; dailBillId: ObjectId | null }> {
  const fromCountry = ref.countryId; // UK (releasing)
  const toCountry = (ref.targetCountryId ?? "IE") as CountryId; // IE (admitting)

  const westminsterBillId = await createConsentBill(db, {
    ref,
    countryId: fromCountry,
    title: "Northern Ireland (Reunification) Bill",
    summary:
      "A bill for the United Kingdom to release Northern Ireland following its reunification " +
      "referendum, so it may join the Republic of Ireland. The Commons must consent for the " +
      "union to take effect.",
    sponsorName: "His Majesty's Government",
    currentTurn,
  });

  const irelandIsPlayerEnabled = await isCountryEnabledForPlayers(db, toCountry);
  const dailBillId = irelandIsPlayerEnabled
    ? await createConsentBill(db, {
        ref,
        countryId: toCountry,
        title: "Reunification with Northern Ireland",
        summary:
          "A bill to admit Northern Ireland into the Republic of Ireland following its reunification " +
          "referendum. The Dáil must consent for the union to take effect.",
        sponsorName: "Government of Ireland",
        currentTurn,
      })
    : null;

  return { westminsterBillId, dailBillId };
}

/**
 * Create the single consent bill for a passed independence referendum: the
 * parent's legislature must consent to release the region as a new sovereign
 * country. It starts in the lower chamber and follows the country's ordinary
 * bill lifecycle (a second chamber and a presidential signature where the
 * country has them). There is no admitting parliament, so no counterpart bill.
 */
export async function createIndependenceConsentBill(
  db: Db,
  ref: Referendum,
  currentTurn: number
): Promise<{ westminsterBillId: ObjectId }> {
  const copy = independenceCopy(ref.regionId, (id) => getCountryConfig(id as CountryId)?.name);
  const westminsterBillId = await createConsentBill(db, {
    ref,
    countryId: ref.countryId,
    title: `${copy.region} (Independence) Bill`,
    summary:
      `A bill for ${copy.parent} to release ${copy.region} as an independent sovereign ` +
      `country following its independence referendum. ${capitalize(copy.body)} must consent for ` +
      "independence to take effect.",
    sponsorName: copy.sponsor,
    currentTurn,
    category: "independence",
  });
  return { westminsterBillId };
}
