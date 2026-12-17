import { ObjectId, type Db, type Document } from "mongodb";
import { withAtomicResult } from "@/lib/db/withAtomicResult";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { getCountryStateCollection } from "@/lib/db/collections/countryState";
import { governmentFormationsCollection } from "@/lib/db/repositories/governmentFormations";
import type { GovernmentFormation } from "@/lib/db/types/governmentFormation";
import type { CountryState } from "@/lib/db/types/countryState";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { getRegisteredCountryIds } from "@/lib/country/registeredCountries";
import { countryGameStatesCollection } from "@/lib/db/repositories/countryGameStates";
import { loadGermanElectorates } from "./loadGermanElectorates";
import type { GermanReferendumResult, GermanReferendumWindow } from "./germanReferendums";
import { germanPeacefulReferendumsCollection } from "@/lib/db/repositories/germanPeacefulReferendums";

export type Germany = "DE" | "DD";
interface Consent {
  countryId: Germany;
  governmentType: string;
  actorId: ObjectId;
  cycle: number;
  formedAt: Date;
  headCharacterId: ObjectId | null;
  headNppId: ObjectId | null;
  partyId: string | null;
}
export interface GermanPeacefulReferendum extends Document {
  _id: string;
  kind: "proposal";
  worldEpochId: string;
  status:
    | "consenting"
    | "campaigning"
    | "rejected"
    | "expired"
    | "approved_pending_reunification"
    | "reunified";
  settlementId?: ObjectId;
  result?: GermanReferendumResult;
  approvals: Partial<Record<Germany, Consent>>;
  createdTurn: number;
  window?: GermanReferendumWindow;
}
interface ActiveLock extends Document {
  _id: "active";
  kind: "lock";
  proposalId: string;
}
type StoredRow = GermanPeacefulReferendum | ActiveLock;
const germanCountries = ["DE", "DD"] as const;
const fail = (error: string) => ({ ok: false as const, error });

function sameGovernment(a: Consent, b: Consent): boolean {
  return (
    a.countryId === b.countryId &&
    a.governmentType === b.governmentType &&
    a.cycle === b.cycle &&
    a.formedAt.getTime() === b.formedAt.getTime() &&
    String(a.headCharacterId) === String(b.headCharacterId) &&
    String(a.headNppId) === String(b.headNppId) &&
    a.partyId === b.partyId
  );
}

/** Each approval is held by a named government; starting the ballot requires
 * both current governments, under the same transactional office fences. */
export async function consentGermanReferendum(
  db: Db,
  input: {
    countryId: Germany;
    actorId: ObjectId;
    proposalId?: string;
  }
): Promise<{ ok: true; proposal: GermanPeacefulReferendum } | { ok: false; error: string }> {
  try {
    return await withAtomicResult(db, async (tx) => {
      if (input.countryId !== "DE" && input.countryId !== "DD") return fail("Invalid government");
      const state = await gameStateCollection(tx).findOne({ _id: "current" });
      if (
        !state?.worldEpochId ||
        !state.preset ||
        state.isProcessing ||
        state.processingTargetTurn != null ||
        !Number.isSafeInteger(state.currentTurn) ||
        state.currentTurn < 0
      )
        return fail("World is not ready");
      const gameFence = await gameStateCollection(tx).updateOne(
        {
          _id: "current",
          worldEpochId: state.worldEpochId,
          currentTurn: state.currentTurn,
          isProcessing: { $ne: true },
          processingTargetTurn: null,
        },
        { $inc: { germanReferendumRevision: 1 } }
      );
      if (!gameFence.matchedCount) return fail("Turn changed");
      const registered = await getRegisteredCountryIds(tx);
      if (!registered.includes("DE") || !registered.includes("DD"))
        return fail("Both German states must exist");
      const governments = governmentFormationsCollection<
        GovernmentFormation & { germanReferendumRevision?: number }
      >(tx);
      const countries = getCountryStateCollection<
        CountryState & { germanReferendumRevision?: number }
      >(tx);
      const countryIds = [...germanCountries];
      const countryRows = await countries.find({ _id: { $in: countryIds } }).toArray();
      const governmentRows = await governments.find({ _id: { $in: countryIds } }).toArray();
      const current: Partial<Record<Germany, Consent>> = {};
      for (const countryId of germanCountries) {
        const country = countryRows.find((row) => row._id === countryId);
        const gov = governmentRows.find((row) => row._id === countryId);
        if (
          !country ||
          country.governmentType === "presidential" ||
          !gov ||
          gov.status !== "formed" ||
          !Number.isSafeInteger(gov.cycle) ||
          !(gov.formedAt instanceof Date) ||
          !Number.isFinite(gov.formedAt.getTime()) ||
          !!gov.pmCharacterId === !!gov.pmNppId
        )
          return fail("A current government cannot be verified");
        current[countryId] = {
          countryId,
          governmentType: country.governmentType,
          actorId: input.actorId,
          cycle: gov.cycle,
          formedAt: gov.formedAt,
          headCharacterId: gov.pmCharacterId ?? null,
          headNppId: gov.pmNppId ?? null,
          partyId: gov.governingPartyId ?? null,
        };
      }
      const registrationFence = await countryGameStatesCollection(tx).updateMany(
        { _id: { $in: countryIds }, dissolvedTurn: null, absentInEra: { $ne: true } },
        { $inc: { germanReferendumRevision: 1 } }
      );
      if (registrationFence.matchedCount !== countryIds.length)
        return fail("Country registration changed");
      const countryFence = await countries.bulkWrite(
        countryRows.map((country) => ({
          updateOne: {
            filter: { _id: country._id, governmentType: country.governmentType },
            update: { $inc: { germanReferendumRevision: 1 } },
          },
        }))
      );
      const governmentFence = await governments.bulkWrite(
        governmentRows.map((gov) => ({
          updateOne: {
            filter: {
              _id: gov._id,
              status: "formed",
              cycle: gov.cycle,
              formedAt: gov.formedAt,
              pmCharacterId: gov.pmCharacterId ?? null,
              pmNppId: gov.pmNppId ?? null,
              governingPartyId: gov.governingPartyId ?? null,
            },
            update: { $inc: { germanReferendumRevision: 1 } },
          },
        }))
      );
      if (
        countryFence.matchedCount !== countryIds.length ||
        governmentFence.matchedCount !== countryIds.length
      )
        return fail("Government changed");
      const own = current[input.countryId]!;
      if (own.headCharacterId) {
        if (!own.headCharacterId.equals(input.actorId))
          return fail("Only the head of government may approve");
      } else {
        const partyId = Number(own.partyId);
        if (!own.partyId || !Number.isSafeInteger(partyId))
          return fail("Government party unavailable");
        const party = await politicalPartiesCollection(tx).findOne({
          countryId: input.countryId,
          sequentialId: partyId,
          $or: [{ chairId: input.actorId }, { viceChairId: input.actorId }],
        });
        if (!party) return fail("Only a government party officer may approve");
        const fence = await politicalPartiesCollection(tx).updateOne(
          { _id: party._id, $or: [{ chairId: input.actorId }, { viceChairId: input.actorId }] },
          { $inc: { germanReferendumRevision: 1 } }
        );
        if (!fence.matchedCount) return fail("Government party officer changed");
      }
      const rows = germanPeacefulReferendumsCollection<StoredRow>(tx);
      const lock = await rows.findOne<ActiveLock>({ _id: "active", kind: "lock" });
      let proposal: GermanPeacefulReferendum;
      if (!lock) {
        if (input.proposalId) return fail("Proposal is no longer active");
        const id = new ObjectId().toHexString();
        proposal = {
          _id: id,
          kind: "proposal",
          worldEpochId: state.worldEpochId,
          status: "consenting",
          approvals: {},
          createdTurn: state.currentTurn,
        };
        await rows.insertOne({ _id: "active", kind: "lock", proposalId: id });
        await rows.insertOne(proposal);
      } else {
        if (input.proposalId !== lock.proposalId) return fail("Proposal selection is stale");
        const existing = await rows.findOne<GermanPeacefulReferendum>({
          _id: lock.proposalId,
          kind: "proposal",
        });
        if (
          !existing ||
          existing.status !== "consenting" ||
          existing.worldEpochId !== state.worldEpochId
        )
          return fail("Proposal is no longer accepting consent");
        proposal = existing;
      }
      const approvals = { ...proposal.approvals };
      for (const countryId of germanCountries)
        if (approvals[countryId] && !sameGovernment(approvals[countryId]!, current[countryId]!))
          delete approvals[countryId];
      approvals[input.countryId] = own;
      const both = !!approvals.DE && !!approvals.DD;
      const window = both
        ? await loadGermanElectorates(tx, state.currentTurn, state.preset)
        : undefined;
      const next: GermanPeacefulReferendum = {
        ...proposal,
        approvals,
        ...(window ? { status: "campaigning", window } : {}),
      };
      const saved = await rows.updateOne(
        { _id: proposal._id, kind: "proposal", status: "consenting" },
        {
          $set: { approvals: next.approvals, ...(window ? { status: "campaigning", window } : {}) },
        }
      );
      if (!saved.matchedCount) throw new Error("Referendum consent claim lost");
      return { ok: true as const, proposal: next };
    });
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === 11000)
      return fail("Another proposal was opened; refresh and approve it");
    throw error;
  }
}
