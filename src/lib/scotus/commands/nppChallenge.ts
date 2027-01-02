import { ObjectId, type Db } from "mongodb";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { constitutionalChallengesCollection } from "@/lib/db/repositories/constitutionalChallenges";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { governorExecutiveOrdersCollection } from "@/lib/db/repositories/governorExecutiveOrders";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { officialsCountryScope } from "@/lib/db/electedOfficialScope";
import type { ConstitutionalChallenge } from "@/lib/db/types/constitutionalChallenge";
import { challengeVotingCloseTurn } from "@/lib/scotus/rules/constitutionalChallenge";
import { chooseNppChallenge, NPP_CHALLENGE_COOLDOWN_TURNS } from "@/lib/scotus/rules/nppChallenge";
import { describeOrderTarget, docketChallenge } from "./constitutionalChallenge";

/** Lets an NPP governor take a rival party's executive order to the US Supreme Court. */
export async function fileNppConstitutionalChallenge(
  db: Db,
  currentTurn: number
): Promise<ConstitutionalChallenge | null> {
  const orders = await governorExecutiveOrdersCollection(db)
    .find({ countryId: "US", status: "active", expiresAtTurn: { $gt: currentTurn + 1 } })
    .toArray();
  if (orders.length === 0) return null;

  const challenges = constitutionalChallengesCollection(db);
  const [recent, contested, governors, parties, issuers] = await Promise.all([
    challenges.findOne({
      countryId: "US",
      filedByNppId: { $exists: true },
      filedAtTurn: { $gt: currentTurn - NPP_CHALLENGE_COOLDOWN_TURNS },
    }),
    challenges
      .find({ countryId: "US", targetId: { $in: orders.map((order) => String(order._id)) } })
      .toArray(),
    electedOfficialsCollection(db)
      .find({ ...officialsCountryScope("US"), officeType: "governor", nppId: { $ne: null } })
      .sort({ state: 1 })
      .toArray(),
    politicalPartiesCollection(db)
      .find(
        { countryId: "US" },
        { projection: { sequentialId: 1, economicPosition: 1, socialPosition: 1 } }
      )
      .toArray(),
    charactersCollection(db)
      .find(
        { _id: { $in: orders.map((order) => order.issuedByCharacterId) } },
        { projection: { party: 1 } }
      )
      .toArray(),
  ]);
  if (recent) return null;

  const contestedIds = new Set(contested.map((row) => row.targetId));
  const partyByIssuer = new Map(issuers.map((row) => [String(row._id), row.party ?? null]));
  const open = orders.filter((order) => !contestedIds.has(String(order._id)));
  const described = new Map(
    await Promise.all(
      open.map(async (order) => [String(order._id), await describeOrderTarget(db, order)] as const)
    )
  );
  const choice = chooseNppChallenge(
    open.map((order) => {
      const target = described.get(String(order._id))!;
      return {
        orderId: String(order._id),
        stateId: order.stateId,
        issuerParty: partyByIssuer.get(String(order.issuedByCharacterId)) ?? null,
        axis: target.axis,
        targetLean: target.targetLean,
      };
    }),
    governors.flatMap((row) =>
      row.nppId && row.state && row.party
        ? [{ nppId: String(row.nppId), stateId: row.state, party: row.party }]
        : []
    ),
    new Map(
      parties.map((party) => [
        String(party.sequentialId),
        { economic: party.economicPosition, social: party.socialPosition },
      ])
    )
  );
  if (!choice) return null;
  const order = open.find((row) => String(row._id) === choice.orderId)!;
  const filer = governors.find((row) => String(row.nppId) === choice.nppId)!;
  return docketChallenge(db, {
    targetType: "governor_executive_order",
    targetId: choice.orderId,
    stateId: order.stateId,
    ...described.get(choice.orderId)!,
    filedByNppId: new ObjectId(choice.nppId),
    filedByName: filer.characterName?.trim() || "A governor",
    filedByRole: "governor",
    filedAtTurn: currentTurn,
    votingClosesAtTurn: challengeVotingCloseTurn(currentTurn, order.expiresAtTurn),
  });
}
