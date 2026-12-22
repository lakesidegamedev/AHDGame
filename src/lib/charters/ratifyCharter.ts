import { afterCommit, withSessionDb } from "@/lib/db/sessionDb";
import type { Db, ObjectId } from "mongodb";
import { ObjectId as ObjectIdCtor } from "mongodb";
import type { PoliticalParty } from "@/lib/db/types/party";
import type { PartyCharterPlatform } from "@/lib/db/types/partyCharter";
import type { StatePartyOrg } from "@/lib/db/types/statePartyOrg";
import { getNextSequentialId } from "@/lib/db/sequentialId";
import { getCountryState } from "@/lib/countryState";
import { vacateDepartedLeadership } from "@/lib/parties/vacateDepartedLeadership";
import { recomputePartyMemberCount } from "@/lib/parties/recomputePartyMemberCount";
import { withdrawFromPartyLeadershipElections } from "@/lib/elections/withdrawFromPartyLeadershipElections";
import { cleanupCaucusParticipationForCharacters } from "@/lib/caucus/cleanupCaucusParticipationForCharacters";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { statesCollection } from "@/lib/db/repositories/states";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import type { Document } from "mongodb";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { partyChartersCollection } from "@/lib/db/repositories/partyCharters";

/**
 * Internal helper called by `signCharter` once the 3-of-3 threshold is hit.
 * Spawns the `politicalParties` row and transitions the charter to `ratified`
 * with `partyId` set.
 *
 * Party positions are derived from the charter's economic + social axes
 * scaled from `[-60, +60]` to `[-5, +5]`.
 *
 * Idempotent: an already `ratified` charter returns its existing `partyId`.
 * Caller is responsible for transactional safety.
 */

/** Convert charter axis [-60, 60] → party position [-5, 5]. */
function axisToPartyPosition(axis: number): number {
  return Math.max(-5, Math.min(5, axis / 12));
}

export interface RatifyCharterResult {
  partyId: string;
  partySequentialId: number;
  /**
   * True when the new party was created in a country with
   * `governmentType: "onePartyState"`, which forces an initial
   * `regimeStatus: "banned"`. The UI uses this to render the
   * dedicated "banned at creation" explanation panel instead of
   * the standard success state.
   */
  bannedAtCreation: boolean;
}

export async function ratifyCharter(
  charterId: ObjectId,
  db: Db,
  now: Date = new Date()
): Promise<RatifyCharterResult> {
  return withSessionDb(db, (db) => ratifyCharterInTransaction(charterId, db, now));
}

async function ratifyCharterInTransaction(
  charterId: ObjectId,
  db: Db,
  now: Date = new Date()
): Promise<RatifyCharterResult> {
  const charter = await partyChartersCollection(db).findOne({ _id: charterId });
  if (!charter) {
    throw new Error(`Charter ${charterId.toString()} not found`);
  }
  // Idempotent fast-path: charter already ratified.
  if (charter.status === "ratified" && charter.partyId) {
    const existing = await politicalPartiesCollection(db).findOne({
      sequentialId: Number(charter.partyId),
      countryId: charter.countryId,
    });
    return {
      partyId: charter.partyId,
      partySequentialId: Number(charter.partyId),
      bannedAtCreation: existing?.regimeStatus === "banned",
    };
  }

  // Founder slot 0 is the "anchor founder" (the proposer; `draftCharter`
  // always puts them here). They anchor the party's geography (home state
  // for the NPP founding cohort) and the cohort favorability baseline, and
  // are stamped as `createdBy`. They are ALSO seated as the party's first
  // chair at ratification so the party is not headless (wrong color, no logo,
  // no one able to customize it) while awaiting a leadership election.
  // Vice-chair and treasurer start vacant and are decided by the
  // cycle-aligned national leadership elections opened at the end of this
  // function; the chair seat is uncontested only for this first term.
  const anchorFounderCharacterId = charter.foundersCharacterIds[0];
  const anchorFounder = anchorFounderCharacterId
    ? await charactersCollection(db).findOne({ _id: anchorFounderCharacterId })
    : null;

  const sequentialId = await getNextSequentialId(db, "party", charter.countryId);
  const partyIdStr = String(sequentialId);

  // One-party-state guard: player-created parties in a one-party country
  // are born banned. Admin can promote them to "approved" later via the
  // Phase 4 regime-status endpoint. Reads runtime governmentType so a
  // post-Stage-4 conversion immediately allows new parties to spawn
  // un-banned.
  const runtime = await getCountryState(db, charter.countryId);
  const regimeStatus: "banned" | null =
    runtime.governmentType === "onePartyState" ? "banned" : null;

  const platform: PartyCharterPlatform = charter.platform;

  const charterCurrentTurn = await getCurrentTurn(db);
  const newParty: PoliticalParty = {
    _id: new ObjectIdCtor(),
    sequentialId,
    countryId: charter.countryId,
    name: charter.proposedName,
    abbreviation: charter.proposedAbbr,
    color: "#4f46e5", // neutral indigo until chair customizes
    economicPosition: axisToPartyPosition(platform.economic),
    socialPosition: axisToPartyPosition(platform.social),
    // Seat the proposer as first chair so the party isn't headless at
    // birth. Falls back to null if the anchor founder character is missing.
    chairId: anchorFounder?._id ?? null,
    viceChairId: null,
    treasurerId: null,
    committeeIds: [],
    memberCount: anchorFounder ? 1 : 0,
    isDefault: false,
    // D5 — new chartered parties start Minor (PS cap 100, grows by region as
    // they reach ≥20% Org). The partyTierTurn phase graduates them to Major
    // once they hold ≥20% Org in ≥⌈regions/3⌉ regions.
    tier: "minor",
    regimeStatus,
    createdBy: anchorFounder?._id ?? null,
    treasury: 0,
    nationalTaxRate: 0,
    politicalStrength: 0,
    // Chartered parties default to double-approval at ratification,
    // matching default-party seeds.
    transactionApprovalMode: "double",
    createdTurn: charterCurrentTurn,
    createdAt: now,
    updatedAt: now,
  };
  await politicalPartiesCollection(db).insertOne(newParty);

  // Atomic claim: only one concurrent caller wins this transition. The
  // status guard `pending-signatures` ensures double-ratification by
  // racing 3rd-signers cannot double-spawn parties.
  const claim = await partyChartersCollection(db).findOneAndUpdate(
    { _id: charterId, status: "pending-signatures" },
    {
      $set: {
        status: "ratified",
        partyId: partyIdStr,
        ratifiedAt: now,
        // Clear deadlines per schema invariant: ratified charters have no expiry.
        expiresAt: null,
        expiresOnTurn: null,
        founderReplacementDeadline: null,
        founderReplacementDeadlineTurn: null,
        updatedAt: now,
      },
    },
    { returnDocument: "before" }
  );

  if (!claim) {
    // Lost the race — another caller already ratified. Roll back the
    // party row we just inserted (the winner's row is the canonical one)
    // and return the winning ratification's partyId.
    await politicalPartiesCollection(db).deleteOne({ _id: newParty._id });
    const winner = await partyChartersCollection(db).findOne({ _id: charterId });
    if (winner?.status === "ratified" && winner.partyId) {
      const winningParty = await politicalPartiesCollection(db).findOne({
        sequentialId: Number(winner.partyId),
        countryId: charter.countryId,
      });
      return {
        partyId: winner.partyId,
        partySequentialId: Number(winner.partyId),
        bannedAtCreation: winningParty?.regimeStatus === "banned",
      };
    }
    throw new Error(`Charter ${charterId.toString()} ratification race lost without winner`);
  }

  // Phase 6 closeout fix F1 — create one StatePartyOrg row per state in
  // the country so the new party can participate in state-level politics
  // (org / pressure / Reg). Mirrors the legacy POST's initial-org
  // provisioning but starts every state at 0% org with the chair's home
  // state flagged `hasPresence: true`.
  const homeState = anchorFounder?.homeState ?? null;
  const states = await statesCollection(db)
    .find({ countryId: charter.countryId })
    .project<{ _id: string }>({ _id: 1 })
    .toArray();
  if (states.length > 0) {
    const orgRecords: StatePartyOrg[] = states.map((state) => ({
      _id: `${state._id}_${partyIdStr}`,
      stateId: state._id,
      partyId: partyIdStr,
      countryId: charter.countryId,
      organization: 0,
      politicalStrength: 0,
      chairId: null,
      viceChairId: null,
      treasurerId: null,
      treasury: 0,
      stateTaxRate: 0,
      hasPresence: homeState !== null && state._id === homeState,
      createdAt: now,
      updatedAt: now,
    }));
    // Use ordered:false so existing partial provisioning (e.g. from a
    // crashed earlier ratify attempt) doesn't fail the whole insert.
    {
      await statePartyOrgCollection(db).insertMany(orgRecords, { ordered: false });
    }
  }

  // Phase 6 closeout fix F2 — join all 3 founders to the new party. Each
  // founder co-signed the charter; ratification commits them to membership.
  // Old-party memberCounts are decremented. Independent founders keep their
  // governmental candidacies under the new party, while founders departing
  // another party are withdrawn from mismatched candidacies.
  //
  // Founder identity is `characterId` so the lookup is direct (no
  // userId→characters pivot). This also makes multi-character users work
  // correctly: each chartered character moves to the new party
  // independently, even if two of them share a userId.
  const founderCharacters = await charactersCollection(db)
    .find({ _id: { $in: charter.foundersCharacterIds } })
    .toArray();
  // Founders join the new party now — stamp the tenure anchor (leadershipTenure.ts).

  // Group departing founders by their former party so per-party cleanup
  // (memberCount recompute, leadership-election withdrawal) runs once each.
  const departuresByOldParty = new Map<number, ObjectId[]>();
  for (const ch of founderCharacters) {
    const oldPartyStr = ch.party;
    const oldPartySeqId =
      oldPartyStr && oldPartyStr !== "independent" ? parseInt(oldPartyStr, 10) : Number.NaN;
    if (oldPartyStr === partyIdStr) continue;
    await charactersCollection(db).updateOne(
      { _id: ch._id },
      {
        $set: {
          party: partyIdStr,
          partyJoinedAt: now,
          partyJoinedTurn: charterCurrentTurn,
          // Founding a party must not lock you out of leading it. The tenure
          // stamp above starts a 24-turn clock; this marker exempts the three
          // founders from that gate in this party alone (leadershipTenure.ts).
          foundedPartyId: partyIdStr,
          // Founding a party is a join — stamp the durable party-switch
          // cooldown anchor too (mirrors the join route), so a founder who
          // later goes independent still carries it and can't dodge the 24h
          // join cooldown via a leave→rejoin hop. See antiAbuseGuards.ts.
          lastPartySwitchAt: now,
          updatedAt: now,
        },
      }
    );
    // Match the ordinary party-join path: a party switch updates the current
    // affiliation shown for existing seats without vacating those seats.
    await electedOfficialsCollection<Document>(db).updateMany(
      { characterId: ch._id },
      { $set: { party: partyIdStr, updatedAt: now } }
    );
    if (!Number.isNaN(oldPartySeqId)) {
      const departing = departuresByOldParty.get(oldPartySeqId) ?? [];
      departing.push(ch._id);
      departuresByOldParty.set(oldPartySeqId, departing);
    }
    {
      const { transferIndependentCandidaciesToParty, withdrawFromMismatchedPrimaries } =
        await import("@/lib/utils/electionCandidacy");
      if (!oldPartyStr || oldPartyStr === "independent") {
        await transferIndependentCandidaciesToParty(db, ch._id, partyIdStr, now);
      } else {
        await withdrawFromMismatchedPrimaries(ch._id, partyIdStr, db);
      }
    }
    // Founders defecting from another party must not keep active player
    // endorsements of their old party's primary candidates.
    {
      const { withdrawPlayerEndorsementsOnPartyChange } =
        await import("@/lib/elections/playerEndorsements");
      await withdrawPlayerEndorsementsOnPartyChange(db, ch._id, partyIdStr, { now });
    }
  }
  // Drop former-party caucus membership for every founder who actually moved.
  // Charter ratification is a party-switch and must clear factionId the same
  // way leave/join do, or founders stay blocked from founding caucuses in the
  // new party.
  const foundersWhoMoved = founderCharacters
    .filter((ch) => ch.party !== partyIdStr)
    .map((ch) => ch._id);
  if (foundersWhoMoved.length > 0) {
    {
      await cleanupCaucusParticipationForCharacters(db, foundersWhoMoved, {
        removeMembership: true,
        membershipStatus: "left",
        now,
      });
    }
  }
  // Per former party, now that founders have left:
  //   (a) Recompute memberCount from live membership. A blind `$inc: -1` per
  //       founder can drive the stored count negative; recompute is
  //       authoritative and cannot go negative.
  //   (b) Tear the founders out of that party's leadership races: withdraw
  //       their candidacies and delete their (and votes-for-them) ballots.
  for (const [oldSeqId, departingIds] of departuresByOldParty) {
    await recomputePartyMemberCount(db, charter.countryId, oldSeqId);
    await withdrawFromPartyLeadershipElections(
      db,
      departingIds,
      String(oldSeqId),
      charter.countryId
    );
  }
  // F2b (split-cleanup), vacate any leadership slot on the founders'
  // FORMER parties that still points at a departing founder. Founding a new
  // party is a party-switch, but the charter flow only moved `character.party`
  // and decremented memberCount — it never cleared leadership, leaving e.g. a
  // party whose entire leadership chartered a breakaway still listing those
  // three as its own chair / VC / treasurer. The just-created party is still
  // excluded defensively, though it now starts with vacant leadership and
  // has nothing to sweep.
  await vacateDepartedLeadership(
    db,
    charter.countryId,
    founderCharacters.map((ch) => ch._id),
    { exceptPartySequentialId: sequentialId }
  );

  // memberCount on the new party reflects all founder characters (the
  // initial anchor-only count from the insert was a placeholder). Correct
  // it here.
  await politicalPartiesCollection(db).updateOne(
    { _id: newParty._id },
    { $set: { memberCount: founderCharacters.length } }
  );

  // Open the party's first national leadership elections immediately. The
  // shared election sweep keeps the seated founder out of the chair race for
  // this first cycle and opens the vice-chair and treasurer seats now. The
  // hourly leadership-voting phase remains the safety net if this fails.
  {
    const { createMissingNationalElections } =
      await import("@/lib/elections/party/nationalPartyElections");
    await createMissingNationalElections(charterCurrentTurn, undefined, now, charter.countryId, db);
  }

  // Notify each founder that the party is live. Non-fatal. Proposer is
  // seated as chair; vice-chair and treasurer start vacant.
  await afterCommit(db, async () => {
    try {
      const { createNotification } = await import("@/lib/notifications");
      const anchorFounderId = anchorFounder?._id ?? null;
      for (const ch of founderCharacters) {
        if (!ch.userId) continue;
        const isChair = anchorFounderId !== null && ch._id.equals(anchorFounderId);
        const message = isChair
          ? `The charter passed 3-of-3 and the party is now live. As the founder you are the ` +
            `party's first chair. Set your color and logo on the party page. Vice-chair and ` +
            `treasurer elections are open.`
          : `The charter passed 3-of-3 and the party is now live. The founder holds the chair; ` +
            `vice-chair and treasurer elections are open on the party page, so declare your candidacy.`;
        await createNotification({
          userId: ch.userId,
          type: "charter_ratified",
          title: `${charter.proposedName} is now ratified`,
          message,
          metadata: {
            charterId: charter._id.toString(),
            partyId: partyIdStr,
            countryId: charter.countryId,
            href: `/country/${charter.countryId.toLowerCase()}/parties/${partyIdStr}`,
          },
        });
      }
    } catch {
      /* non-fatal */
    }
  });

  // Spawn the founding NPP cohort so the newly-ratified party has presence
  // beyond its 3 chartered characters. Cohort size is 3: NPP 1 always spawns in
  // the anchor founder's home state with the charter's platform positions; NPPs 2
  // and 3 come from `charter.foundingCohort` (player-picked states validated
  // against home-state adjacency, and per-NPP positions). Legacy charters without
  // `foundingCohort` fall back to all 3 in the anchor's home state at platform
  // positions. Same-state double-up is allowed.
  //
  // All 3 are seeded as true believers: loyalty 75-95, ambition 40-55,
  // stubbornness 40-60. Favorability tracks the anchor founder's ±5.
  //
  {
    if (anchorFounder?.homeState) {
      const { generateUniqueNPPName } = await import("@/lib/npp/nameGenerator");
      const { selectPoliticianImage, weightedRandomEthnicity } =
        await import("@/lib/npp/generator");
      const { getNextSequentialId } = await import("@/lib/db/sequentialId");
      const existingNPPs = await nppsCollection<Document>(db)
        .find({ retiredAt: null })
        .project<{ name: string }>({ name: 1 })
        .toArray();
      const existingNames = new Set(existingNPPs.map((n) => n.name));

      const platformEcon = axisToPartyPosition(charter.platform.economic);
      const platformSoc = axisToPartyPosition(charter.platform.social);

      // Pick #1 is always the fixed home-state anchor with platform positions.
      const fixedPick = {
        stateId: anchorFounder.homeState,
        economicPosition: platformEcon,
        socialPosition: platformSoc,
      };
      // Picks #2 and #3 come from the proposer's draft picks. Legacy drafts
      // (no foundingCohort) reuse the fixed home-state anchor — equivalent
      // to "all 3 in home state" with platform positions.
      const cohortSpecs: (typeof fixedPick)[] = charter.foundingCohort
        ? [fixedPick, ...charter.foundingCohort]
        : [fixedPick, { ...fixedPick }, { ...fixedPick }];

      // The anchor founder's favorability is the de facto party baseline at
      // ratification (no party-level favorability field exists yet).
      // Defensive: if they somehow lack favorability, fall back to neutral 50.
      const baselineFavorability =
        typeof anchorFounder.favorability === "number" ? anchorFounder.favorability : 50;

      const npcDocs = [];
      for (let i = 0; i < cohortSpecs.length; i++) {
        const spec = cohortSpecs[i]!;
        let name = generateUniqueNPPName(Array.from(existingNames), 100, charter.countryId);
        if (!name) name = `Founding ${charter.proposedAbbr.toUpperCase()} ${i + 1}`;
        existingNames.add(name);
        const sequentialId = await getNextSequentialId(db, "npp");
        const gender: "male" | "female" = Math.random() < 0.5 ? "male" : "female";
        const ethnicity = weightedRandomEthnicity(charter.countryId);
        const avatarUrl = selectPoliticianImage(charter.countryId, gender, ethnicity, name);
        npcDocs.push({
          _id: new ObjectIdCtor(),
          sequentialId,
          name,
          countryId: charter.countryId,
          homeState: spec.stateId,
          gender,
          ethnicity,
          ...(avatarUrl && { avatarUrl }),
          politicalInfluence: 10,
          favorability: Math.max(0, Math.min(100, baselineFavorability + (Math.random() * 10 - 5))),
          policies: {
            economic: spec.economicPosition,
            social: spec.socialPosition,
          },
          party: partyIdStr,
          currentOffice: null,
          personality: {
            // True believer profile per F4 redesign:
            loyalty: 75 + Math.random() * 20, // [75, 95)
            ambition: 40 + Math.random() * 15, // [40, 55)
            stubbornness: 40 + Math.random() * 20, // [40, 60)
          },
          generatedAt: now,
          retiredAt: null,
          influenceState: { totalTimesInfluenced: 0 },
          funds: 0,
          donorBaseLevel: 0,
          actionPoints: 0,
          lastActionProcessedTurn: 0,
          bucketApprovals: {},
          electionCooldowns: {},
          createdAt: now,
          updatedAt: now,
        });
      }
      await nppsCollection<Document>(db).insertMany(npcDocs);
      // Bump the party's memberCount to reflect the cohort.
      await politicalPartiesCollection(db).updateOne(
        { _id: newParty._id },
        { $inc: { memberCount: npcDocs.length } }
      );
    }
  }

  await afterCommit(db, async () => {
    try {
      const { awardAchievement } = await import("@/lib/achievements");
      await Promise.all(
        founderCharacters
          .filter((fc) => Boolean(fc.userId))
          .map((fc) => awardAchievement(fc.userId, "party_founder", fc._id))
      );
    } catch {
      // Best-effort achievement hook.
    }
  });

  return {
    partyId: partyIdStr,
    partySequentialId: sequentialId,
    bannedAtCreation: regimeStatus === "banned",
  };
}
