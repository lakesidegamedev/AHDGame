import {
  supportsPresidentialSponsorship,
  usOfficialCountryFilter,
} from "@/lib/countries/us/rules/presidentialSponsorship";
import { ObjectId, type Db } from "mongodb";
import type { Character } from "@/lib/db/types/character";
import type { Bill } from "@/lib/db/types/legislation";
import type { Notification } from "@/lib/db/types/notifications";
import type { StateBill } from "@/lib/db/types/stateBill";
import {
  getRegionalExecutiveOfficeKey,
  getSubNationalLegislatureKey,
} from "@/lib/constants/countries";
import { presidentialBillRequestsCollection } from "@/lib/db/repositories/presidentialBillRequests";
import { billsCollection } from "@/lib/db/repositories/bills";
import { stateBillsCollection } from "@/lib/db/repositories/stateBills";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { getCountryStateCollection } from "@/lib/db/collections/countryState";
import {
  loadRuntimeCountryOffices,
  type RuntimeCountryOffices,
} from "@/lib/countries/runtimeOffices";
import { isBannedParty } from "@/lib/turn/onePartyConstraints";
import { resolveBillVoteField } from "@/lib/congress/billVoteField";
import { isVotingDeadlinePassed } from "@/lib/legislature/billVotingWindow";
import { northernIrelandAssemblyAllows } from "@/lib/countries/uk/northernIreland/service";
import { findPendingCabinetNominationChoice } from "@/lib/cabinetNominationChoice";
import { personalPreviousVote } from "@/lib/legislature/rules/votePolicyShift";

function referencedBill(row: Notification) {
  if (row.type === "party_whip_issued" && row.metadata?.targetType === "bill")
    return row.metadata.targetId ?? null;
  if (
    row.type === "bill_vote_open" ||
    row.type === "bill_enrolled" ||
    (row.type === "system" && row.metadata?.stateId)
  )
    return row.metadata?.billId ?? null;
  return undefined;
}

interface Viewer {
  characterId: string;
  seats: { officeType: string; state?: string }[];
  layout: RuntimeCountryOffices;
  now: Date;
  turn: number;
  banned: boolean;
}

function stillNeedsVote(row: Notification, vote: string | undefined) {
  if (row.type === "party_whip_issued") return !vote || row.metadata?.direction !== vote;
  return !vote;
}

function openWindow(
  row: Notification,
  start: Date | undefined,
  end: Date | undefined,
  endTurn: number | undefined,
  viewer: Viewer
) {
  return (
    !(start && row.createdAt < start) &&
    !isVotingDeadlinePassed(end, viewer.now, endTurn, viewer.turn)
  );
}

function nationalAction(row: Notification, bill: Bill, view: Viewer) {
  if (row.type === "bill_enrolled")
    return bill.status === "enrolled" && view.seats.some((s) => s.officeType === "president");
  const { config, lowerOfficeType, upperOfficeType, jointSittingOfficeTypes } = view.layout;
  const lower = config.legislature.lowerChamber;
  if (view.banned || lower.elected === false || lower.seats < 1) return false;
  const { status } = bill;
  if (
    !["active", "active_other", "active_both", "override_shugiin", "veto_override"].includes(status)
  )
    return false;
  const chamber = bill.currentChamber === "joint" ? lower.key : bill.currentChamber;
  const chamberOffice =
    chamber === lower.key
      ? lowerOfficeType
      : chamber === config.legislature.upperChamber?.key
        ? upperOfficeType
        : undefined;
  const dual = status === "active_both" || status === "veto_override";
  const seat = view.seats.find(
    (s) =>
      jointSittingOfficeTypes.includes(s.officeType) && (dual || chamberOffice === s.officeType)
  );
  if (
    !seat ||
    (row.metadata?.chamberOfficeType && row.metadata.chamberOfficeType !== seat.officeType)
  )
    return false;
  const key = view.characterId;
  const field = resolveBillVoteField(bill, { voterOfficeType: seat.officeType, lowerOfficeType });
  if (field === "vetoOverrideVotes")
    return (
      openWindow(
        row,
        bill.overrideVotingStartedAt,
        bill.overrideVotingEndsAt,
        bill.overrideVotingEndsOnTurn,
        view
      ) &&
      stillNeedsVote(
        row,
        personalPreviousVote(bill.vetoOverrideVotes?.[key], bill.vetoOverrideWhippedFromVote?.[key])
      )
    );
  if (field === "otherChamberVotes")
    return (
      openWindow(
        row,
        bill.otherChamberVotingStartedAt,
        bill.otherChamberVotingEndsAt,
        bill.otherChamberVotingEndsOnTurn,
        view
      ) &&
      stillNeedsVote(
        row,
        personalPreviousVote(bill.otherChamberVotes?.[key], bill.otherChamberWhippedFromVote?.[key])
      )
    );
  return (
    openWindow(row, bill.votingStartedAt, bill.votingEndsAt, bill.votingEndsOnTurn, view) &&
    stillNeedsVote(row, personalPreviousVote(bill.votes?.[key], bill.whippedFromVote?.[key]))
  );
}

function stateAction(row: Notification, bill: StateBill, view: Viewer) {
  if (bill.stateId !== row.metadata?.stateId) return false;
  const country = bill.countryId ?? "US";
  const executive = row.type === "system";
  const office = executive
    ? getRegionalExecutiveOfficeKey(country)
    : getSubNationalLegislatureKey(country);
  if (!view.seats.some((s) => s.officeType === office && s.state === bill.stateId)) return false;
  if (executive) return bill.status === "passed";
  return (
    !view.banned &&
    bill.status === "active" &&
    openWindow(row, bill.votingStartedAt, bill.votingEndsAt, bill.votingEndsOnTurn, view) &&
    stillNeedsVote(row, bill.votes?.[view.characterId])
  );
}

/** A read inbox entry is history; an unread page prompt must still lead to an available decision. */
export async function currentPageActions(
  db: Db,
  rows: Notification[],
  active: Pick<Character, "_id" | "countryId" | "party">,
  now: Date
) {
  const ids = new Map<string, ObjectId>();
  for (const row of rows) {
    const id = referencedBill(row);
    if (typeof id === "string" && ObjectId.isValid(id)) ids.set(id, new ObjectId(id));
  }
  const cabinet = rows.some(
    (r) => r.type === "system" && r.metadata?.type === "cabinet_choice_offered"
  );
  const sponsorshipIds = rows.flatMap((r) => {
    const id = r.metadata?.requestId;
    return r.metadata?.type === "presidential_sponsorship_requested" &&
      typeof id === "string" &&
      ObjectId.isValid(id)
      ? [new ObjectId(id)]
      : [];
  });
  if (!ids.size && !cabinet && !sponsorshipIds.length)
    return rows.filter(
      (r) =>
        referencedBill(r) === undefined && r.metadata?.type !== "presidential_sponsorship_requested"
    );
  const key = active._id.toString();
  const country = active.countryId ?? "US";
  const checkSponsorship = sponsorshipIds.length > 0 && supportsPresidentialSponsorship(country);
  const filter = { _id: { $in: [...ids.values()] } };
  const projection = {
    countryId: 1,
    stateId: 1,
    status: 1,
    currentChamber: 1,
    votingStartedAt: 1,
    votingEndsAt: 1,
    votingEndsOnTurn: 1,
    otherChamberVotingStartedAt: 1,
    otherChamberVotingEndsAt: 1,
    otherChamberVotingEndsOnTurn: 1,
    overrideVotingStartedAt: 1,
    overrideVotingEndsAt: 1,
    overrideVotingEndsOnTurn: 1,
    [`votes.${key}`]: 1,
    [`otherChamberVotes.${key}`]: 1,
    [`vetoOverrideVotes.${key}`]: 1,
    [`whippedFromVote.${key}`]: 1,
    [`otherChamberWhippedFromVote.${key}`]: 1,
    [`vetoOverrideWhippedFromVote.${key}`]: 1,
  };
  const regional = rows.some((row) => row.metadata?.stateId && referencedBill(row));
  const [national, states, seats, clock, regime, party, sponsorships] = await Promise.all([
    ids.size
      ? billsCollection(db)
          .find(
            {
              ...filter,
              status: {
                $in: [
                  "active",
                  "active_other",
                  "active_both",
                  "override_shugiin",
                  "veto_override",
                  "enrolled",
                ],
              },
            },
            { projection }
          )
          .toArray()
      : [],
    regional
      ? stateBillsCollection(db)
          .find({ ...filter, status: { $in: ["active", "passed"] } }, { projection })
          .toArray()
      : [],
    electedOfficialsCollection(db)
      .find(
        {
          ...(checkSponsorship ? usOfficialCountryFilter() : { countryId: country }),
          characterId: active._id,
          isNPP: { $ne: true },
        },
        { projection: { officeType: 1, state: 1, countryId: 1 } }
      )
      .toArray(),
    gameStateCollection(db).findOne(
      { _id: "current" },
      { projection: { currentTurn: 1, preset: 1 } }
    ),
    getCountryStateCollection(db).findOne({ _id: country }, { projection: { governmentType: 1 } }),
    ids.size && active.party
      ? politicalPartiesCollection(db).findOne(
          { countryId: country, sequentialId: Number(active.party) },
          { projection: { regimeStatus: 1 } }
        )
      : null,
    checkSponsorship
      ? presidentialBillRequestsCollection(db)
          .find({ _id: { $in: sponsorshipIds }, status: "open" }, { projection: { _id: 1 } })
          .toArray()
      : [],
  ]);
  const availableRequests = new Set(sponsorships.map((s) => s._id.toString()));
  const turn = clock?.currentTurn ?? 0;
  const [layout, pendingCabinet, niOpen] = await Promise.all([
    loadRuntimeCountryOffices(db, country, clock?.preset),
    cabinet ? findPendingCabinetNominationChoice(db, active._id, turn) : null,
    states.some((b) => b.stateId === "NIR")
      ? northernIrelandAssemblyAllows(db, country, "NIR")
      : true,
  ]);
  const viewer = {
    characterId: key,
    layout,
    seats: seats.filter((s) => s.countryId === country),
    turn,
    now,
    banned: isBannedParty(regime ?? layout.config, party),
  };
  const billsById = new Map(national.map((b) => [b._id.toString(), b]));
  const statesById = new Map(states.map((b) => [b._id.toString(), b]));
  return rows.filter((row) => {
    if (row.metadata?.type === "presidential_sponsorship_requested")
      return (
        checkSponsorship &&
        typeof row.metadata.requestId === "string" &&
        availableRequests.has(row.metadata.requestId) &&
        seats.some((s) => s.officeType === "house" || s.officeType === "senate")
      );
    if (row.metadata?.type === "cabinet_choice_offered")
      return !!pendingCabinet && row.metadata.nominationId === pendingCabinet._id.toString();
    const id = referencedBill(row);
    if (id === undefined) return true;
    if (typeof id !== "string") return false;
    if (row.metadata?.stateId) {
      const bill = statesById.get(id);
      return (
        !!bill &&
        (bill.countryId ?? "US") === country &&
        (bill.stateId !== "NIR" || niOpen) &&
        stateAction(row, bill, viewer)
      );
    }
    const bill = billsById.get(id);
    return !!bill && (bill.countryId ?? "US") === country && nationalAction(row, bill, viewer);
  });
}
