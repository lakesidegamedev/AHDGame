/**
 * Stage 3 — "Respond to faction split" decision handler.
 *
 * Fires when partyConfidence stays below 15 for 24 turns AND the
 * faction split has spawned a defected party. The decision payload
 * carries `{ defectedPartySequentialId, defectorCount }` from the
 * Stage 3 transition. Four options + an "ignore" default.
 */
import type { Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { NPP } from "@/lib/db/types/npp";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { DecisionHandler, DecisionOption } from "./types";
import { adjustLeaderConfidence, installNewLeader } from "@/lib/turn/rulingPartyConfidence";
import { adjustPopularLegitimacy } from "@/lib/turn/popularLegitimacy";
import { recordPurgeEvent, banApprovedParty } from "@/lib/onePartyState/partyEffectAdapters";
import { resetStage3Dwell } from "@/lib/onePartyState/escalationStateMutators";
import { loadRuntimeCountryOffices } from "@/lib/countries/runtimeOffices";
import { appointPrimeMinister } from "@/lib/turn/parliamentaryGovernment";
import { getGovernmentFormationsCollection } from "@/lib/db/collections/governmentFormation";
import { getCountryState } from "@/lib/countryState";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { nppsCollection } from "@/lib/db/repositories/npps";

const negotiate: DecisionOption = {
  id: "negotiate",
  label: "Negotiate (offer power-sharing)",
  description:
    "Bring the defected faction back into the ruling party. Costs intra-party confidence (hardliners read it as weakness) but lifts public mood, re-merges the defectors, and resets the Stage 3 dwell counter.",
  async apply(ctx) {
    const partyId = readDefectedPartyId(ctx.decision.payload);
    if (partyId === null) {
      throw new Error(
        "stage3.respondToFactionSplit.negotiate requires payload.defectedPartySequentialId"
      );
    }
    await adjustLeaderConfidence(
      ctx.db,
      ctx.countryId,
      ctx.leaderCharacterId,
      -4,
      "Decision: Negotiate with defected faction",
      ctx.currentTurn
    );
    await adjustPopularLegitimacy(
      ctx.db,
      ctx.countryId,
      ctx.leaderCharacterId,
      8,
      "Decision: Negotiate with defected faction",
      ctx.currentTurn
    );
    await reMergeDefectors(ctx.db, ctx.countryId, partyId);
    await resetStage3Dwell(ctx.db, ctx.countryId);
  },
};

const purgeDefectors: DecisionOption = {
  id: "purgeDefectors",
  label: "Purge the defectors",
  description:
    "Crush the splinter party. Flips the defected party from `approved` to `banned` and inserts an extreme-severity `faction` purge event. On the next per-turn tick the popular driver reads the purge as repression (significant popular hit, no anti-corruption carve-out) and the intra-party driver reads it as a confidence shock — both bleed in over subsequent turns rather than landing as a single fixed delta. No direct popular benefit; the public sees it as vindictive.",
  async apply(ctx) {
    const partyId = readDefectedPartyId(ctx.decision.payload);
    if (partyId === null) {
      throw new Error(
        "stage3.respondToFactionSplit.purgeDefectors requires payload.defectedPartySequentialId"
      );
    }
    await recordPurgeEvent(ctx.db, ctx.countryId, {
      severity: "extreme",
      kind: "faction",
      reason: "Stage 3: purge defected faction",
      turn: ctx.currentTurn,
    });
    await banApprovedParty(ctx.db, ctx.countryId, partyId);
  },
};

const concedeLeadership: DecisionOption = {
  id: "concedeLeadership",
  label: "Concede leadership",
  description:
    "Step down. The senior defector takes office as the new leader (intra-party confidence resets to 75 on a brand-new leader-state row). The defected party is promoted to ruling and the previously-ruling party demoted to approved. The new leader gets +5 popular and the Stage-3 dwell counter resets to 0. The escalation stage label stays at `internalChallenge` until popular climbs back above 60 — the state machine is forward-only — but Stage-4 collapse cannot fire while the dwell counter is reset and the new leader's intra-party confidence is high.",
  async apply(ctx) {
    const partyId = readDefectedPartyId(ctx.decision.payload);
    if (partyId === null) {
      throw new Error(
        "stage3.respondToFactionSplit.concedeLeadership requires payload.defectedPartySequentialId"
      );
    }

    // A successor must hold a legislative seat, whether player or NPP.
    const offices = await loadRuntimeCountryOffices(ctx.db, ctx.countryId);
    const successor = await electedOfficialsCollection(ctx.db).findOne(
      {
        party: String(partyId),
        countryId: ctx.countryId,
        officeType: offices.lowerOfficeType,
        $or: [
          { characterId: { $exists: true, $ne: null } },
          { nppId: { $exists: true, $ne: null } },
        ],
      },
      { sort: { electedAt: 1, _id: 1 } }
    );
    if (!successor || (!successor.characterId && !successor.nppId)) {
      throw new Error(`concedeLeadership: no seated successor in party ${partyId}`);
    }
    const successorRef = successor.characterId ?? { kind: "npp" as const, id: successor.nppId! };

    // Promote the defected party to ruling, demote the prior ruling
    // party to approved. updateCountryState invalidates the cache so
    // subsequent reads see the new rulingPartyId.
    const runtime = await getCountryState(ctx.db, ctx.countryId);
    if (runtime.rulingPartyId !== null) {
      await politicalPartiesCollection(ctx.db).updateOne(
        { sequentialId: runtime.rulingPartyId, countryId: ctx.countryId },
        { $set: { regimeStatus: "approved", updatedAt: new Date() } }
      );
    }
    await politicalPartiesCollection(ctx.db).updateOne(
      { sequentialId: partyId, countryId: ctx.countryId },
      { $set: { regimeStatus: "ruling", updatedAt: new Date() } }
    );
    const { updateCountryState } = await import("@/lib/countryState");
    await updateCountryState(ctx.db, ctx.countryId, { rulingPartyId: partyId });

    await appointPrimeMinister(
      ctx.db,
      ctx.countryId,
      successor.characterId ?? null,
      successor.characterId ? null : successor.nppId,
      successor.characterName ?? "Successor",
      new Date()
    );
    await getGovernmentFormationsCollection(ctx.db).updateOne(
      { _id: ctx.countryId },
      {
        $set: {
          status: "formed",
          pmCharacterId: successor.characterId ?? null,
          pmNppId: successor.characterId ? null : successor.nppId,
          pmName: successor.characterName ?? "Successor",
          governingPartyId: String(partyId),
          formationType: "majority",
          coalitionId: null,
          coalitionPartyIds: null,
          formedTurn: ctx.currentTurn,
          formedAt: new Date(),
          updatedAt: new Date(),
        },
      }
    );
    await installNewLeader(
      ctx.db,
      ctx.countryId,
      successorRef,
      "premier",
      String(partyId),
      ctx.currentTurn
    );
    // Popular +5 on the NEW leader's state. Apply only after install so
    // the leader-state row exists.
    await adjustPopularLegitimacy(
      ctx.db,
      ctx.countryId,
      successorRef,
      5,
      "Decision: Conceded leadership",
      ctx.currentTurn
    );
    await resetStage3Dwell(ctx.db, ctx.countryId);
  },
};

const ignore: DecisionOption = {
  id: "ignore",
  label: "Ignore",
  description:
    "Take no public action. The Stage 4 dwell counter starts accumulating immediately and the regime slides toward collapse.",
  async apply(_ctx) {
    // No-op — the per-turn driver already accumulates Stage 4 dwell
    // from the internalChallenge stage onward. Decision exists for
    // player clarity (and to clear the queue slot).
  },
};

async function reMergeDefectors(
  db: Db,
  countryId: CountryId,
  defectedPartyId: number
): Promise<void> {
  const runtime = await getCountryState(db, countryId);
  if (runtime.rulingPartyId === null) return;
  const now = new Date();
  // Re-assign every character whose party === defected party back to
  // the ruling party.
  await charactersCollection(db).updateMany(
    { countryId, party: String(defectedPartyId) },
    { $set: { party: String(runtime.rulingPartyId), updatedAt: now } }
  );
  await electedOfficialsCollection(db).updateMany(
    { countryId, party: String(defectedPartyId) },
    { $set: { party: String(runtime.rulingPartyId) } }
  );
  await nppsCollection(db).updateMany(
    { countryId, party: String(defectedPartyId) },
    { $set: { party: String(runtime.rulingPartyId), updatedAt: now } }
  );
  // Defected party is now empty — flip to banned so it doesn't linger
  // as a ghost approved party with no members.
  await politicalPartiesCollection(db).updateOne(
    { sequentialId: defectedPartyId, countryId },
    { $set: { regimeStatus: "banned", memberCount: 0, updatedAt: now } }
  );
}

function readDefectedPartyId(payload: Record<string, unknown>): number | null {
  const raw = payload["defectedPartySequentialId"];
  return typeof raw === "number" && Number.isFinite(raw) ? raw : null;
}

export const stage3RespondToFactionSplitHandler: DecisionHandler = {
  kind: "stage3.respondToFactionSplit",
  options: [negotiate, purgeDefectors, concedeLeadership, ignore],
  defaultOptionId: "ignore",
};
