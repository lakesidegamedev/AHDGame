import { ObjectId, type Db } from "mongodb";
import type { Corporation, CorporationCeoPay } from "@/lib/db/types/corporation";
import { characterCeoResidencyFailure } from "@/lib/corporations/ceoEligibilityRules";
import { resolveControllingCorporateParent } from "@/lib/corporations/reservedCorporateHoldings";
import {
  corporationLane,
  gatherCaretakerAffiliations,
  pickCaretakerNpp,
} from "@/lib/corporations/caretakerCeo";
import { nppCeoSelectionLane } from "@/lib/corporations/nppCeoAffiliations";
import { openCeoTenure, closeCeoTenure } from "@/lib/corporations/ceoHistory";
import {
  CEO_PAY_REVIEW_TURNS,
  ceoBaseSalary,
  ceoLevel,
  ceoSalaryUnit,
  nextPayReviewTurn,
} from "@/lib/corporations/rules/nppCeoCareer";
import {
  DEFAULT_CEO_ALIGNMENT,
  effectiveSubsidiaryGovernanceGrade,
  governanceHireTerms,
} from "@/lib/corporations/rules/subsidiaryGovernance";
import { trailingDailyResults } from "@/lib/turn/corporation/nppCeoPay";
import { canActOnCorporationAsParent } from "../authorization";
import { subsidiaryCeoBlockMessage, subsidiaryCeoBlockReason } from "../helpers";
import { collectSiblingSubsidiaryCeoUserIds, resolveParentCeoUserId } from "../parentContext";
import { fail, type SubsidiaryCommandResult } from "../commandTypes";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { nppsCollection } from "@/lib/db/repositories/npps";

export interface AppointSubsidiaryCeoInput {
  sub: Corporation;
  callerUserId: ObjectId;
  /** The character the caller is playing as; a sibling character is not the parent CEO. */
  callerCharacterId?: string | null;
  ceoType: "character" | "npp";
  characterId?: ObjectId;
  forcedNppId?: string;
  /** When replacing an NPP executive, optionally carry forward an active group mandate. */
  preserveDirection?: boolean;
  turn: number;
  now: Date;
}

/**
 * Parent CEO reseats a formalized subsidiary's CEO.
 *
 * The NPP path installs a full subsidiary NPP executive (never setting a
 * `caretakerCeo` stash), so parent mandates (`groupDirection`), operator
 * policies, and Group Supply all work immediately, and the parent can hire,
 * upgrade, or swap NPP executives freely.
 */
export async function appointSubsidiaryCeo(
  db: Db,
  input: AppointSubsidiaryCeoInput
): Promise<
  SubsidiaryCommandResult<{
    ceoType: "character" | "npp";
    nppId?: string;
    nppName?: string;
    level?: number;
  }>
> {
  const { sub, callerUserId, ceoType, characterId, forcedNppId, turn, now } = input;

  if (
    !(await canActOnCorporationAsParent(
      db,
      { userId: callerUserId.toString(), activeCharacterId: input.callerCharacterId },
      sub
    ))
  ) {
    return fail("You are not authorized to manage this subsidiary.", 403);
  }

  const controllingParent = await resolveControllingCorporateParent(db, sub);
  if (!controllingParent) return fail("This corporation is no longer a subsidiary.", 409);
  const parent = await corporationsCollection(db).findOne({ _id: controllingParent.corporationId });
  if (!parent) return fail("Parent corporation not found.", 404);

  if (ceoType === "npp") {
    const lane = corporationLane(sub);
    const sectorLane = forcedNppId ? undefined : await nppCeoSelectionLane(db, sub.countryId, lane);
    const affiliations = await gatherCaretakerAffiliations(db, sub.countryId, {
      withTrackRecords: true,
    });
    const nppId = pickCaretakerNpp(affiliations, forcedNppId, sectorLane ?? lane);
    if (!nppId) {
      return fail(
        forcedNppId
          ? "Selected NPP executive is not available in this country."
          : "No eligible NPP executive is available in this country."
      );
    }
    const nppOid = new ObjectId(nppId);
    const npp = await nppsCollection(db).findOne(
      { _id: nppOid },
      { projection: { name: 1, ceoTrackRecord: 1 } }
    );
    if (!npp) return fail("Selected NPP executive could not be found.");

    const level = ceoLevel(lane ? npp.ceoTrackRecord?.[lane] : undefined);
    const boardSeats = sub.boardOfDirectors ?? [];
    const govGrade = effectiveSubsidiaryGovernanceGrade({
      storedRating: sub.governanceRating,
      boardSeatsFilled: boardSeats.filter((s) => s.directorCharacterId != null).length,
      boardSeatTotal: boardSeats.length,
      boardReputation: sub.boardReputation,
      boardScandals: sub.boardScandals,
    });
    const hireTerms = governanceHireTerms(govGrade, level);
    if (!hireTerms.eligible) {
      return fail(
        "Elite (L8+) executives decline appointment while this subsidiary's governance rating is F.",
        409
      );
    }

    const previousCeoId = sub.ceoId;
    const ceoPay: CorporationCeoPay = {
      ceoId: nppId,
      appointedTurn: turn,
      nextReviewTurn: nextPayReviewTurn(turn, turn, turn + CEO_PAY_REVIEW_TURNS),
      level,
      alignment: DEFAULT_CEO_ALIGNMENT,
      alignmentUpdatedTurn: turn,
    };

    const trailing = await trailingDailyResults(db, [sub._id], turn).catch(
      () => new Map<string, { revenue: number; profit: number; priorProfit: number }>()
    );
    const dailyRevenue = trailing.get(sub._id.toString())?.revenue ?? 0;
    const initialSalary =
      dailyRevenue > 0
        ? Math.round(
            ceoBaseSalary(
              level,
              ceoSalaryUnit(dailyRevenue),
              sub.operatorPolicy?.compensationTier
            ) * hireTerms.riskPremiumMult
          )
        : undefined;

    if (previousCeoId) await closeCeoTenure(db, sub._id, { holderId: previousCeoId, turn });
    await openCeoTenure(db, sub._id, { holderId: nppOid, ceoType: "npp", turn });

    // Read back the fresh tenure length so an optional preserved groupDirection
    // matches `groupOperator(sub, rootId).ceoTenureKey` on the next turn.
    const refreshed = input.preserveDirection
      ? await corporationsCollection(db).findOne(
          { _id: sub._id },
          { projection: { ceoHistory: 1, groupDirection: 1 } }
        )
      : null;
    const nextTenureKey = refreshed
      ? JSON.stringify([
          refreshed.ceoHistory?.length ?? 0,
          refreshed.ceoHistory?.at(-1)?.startTurn ?? null,
          refreshed.ceoHistory?.at(-1)?.endTurn ?? null,
        ])
      : undefined;

    const SYSTEM_USER = new ObjectId("000000000000000000000000");
    const setFields: Record<string, unknown> = {
      ceoId: nppOid,
      ceoType: "npp",
      ceoVacant: false,
      ceoPay,
      ...(initialSalary != null ? { ceoSalary: initialSalary } : {}),
      updatedAt: now,
    };
    if (sub.userId && !sub.userId.equals(SYSTEM_USER)) {
      setFields.userId = SYSTEM_USER;
    }
    if (input.preserveDirection && refreshed?.groupDirection && nextTenureKey) {
      setFields.groupDirection = {
        ...refreshed.groupDirection,
        ceoId: nppId,
        ceoTenureKey: nextTenureKey,
        setTurn: turn,
      };
    }

    await corporationsCollection(db).updateOne(
      { _id: sub._id },
      {
        $set: setFields,
        $unset: {
          caretakerCeo: "",
          caretakerCooldownUntilTurn: "",
          pendingCeoCharacterId: "",
          ceoVacantSinceTurn: "",
        },
      }
    );
    return { ok: true, ceoType: "npp", nppId, nppName: npp.name, level };
  }

  // Character path.
  if (!characterId) return fail("A character is required to appoint a human CEO.");
  const character = await charactersCollection(db).findOne(
    { _id: characterId },
    { projection: { userId: 1, homeState: 1, countryId: 1 } }
  );
  if (!character || !character.userId) {
    return fail("The selected character cannot serve as CEO (no owning player).");
  }
  const residencyFailure = characterCeoResidencyFailure(character, sub);
  if (residencyFailure === "headquarters-state") {
    return fail("The appointed CEO must reside in the subsidiary's headquarters state.", 403);
  }
  if (residencyFailure === "country") {
    return fail("The appointed CEO must reside in the subsidiary's home country.", 403);
  }

  // One-person rule keys on sitting humans, not NPP-caretaker stash.
  const parentOwnerUserId = parent.userId;
  const parentCeoUserId = await resolveParentCeoUserId(db, parent);
  const siblingCeoUserIds = await collectSiblingSubsidiaryCeoUserIds(db, parent._id, sub._id);
  const block = subsidiaryCeoBlockReason({
    candidateUserId: character.userId,
    parentOwnerUserId,
    parentCeoUserId,
    siblingSubsidiaryCeoUserIds: siblingCeoUserIds,
    candidateCharacterId: characterId,
    parentCeoCharacterId: parent.ceoType === "character" ? parent.ceoId : null,
    parentCountryId: parent.countryId,
    targetCountryId: sub.countryId,
  });
  if (block) return fail(subsidiaryCeoBlockMessage(block), 403);

  // Reseat: close the current holder's tenure, then set the new human CEO.
  const previousCeoId = sub.ceoId;
  await corporationsCollection(db).updateOne(
    { _id: sub._id },
    {
      $set: {
        ceoId: characterId,
        ceoType: "character",
        userId: character.userId,
        ceoVacant: false,
        updatedAt: now,
      },
      $unset: { caretakerCeo: "", pendingCeoCharacterId: "", ceoPay: "" },
    }
  );
  if (previousCeoId) await closeCeoTenure(db, sub._id, { holderId: previousCeoId, turn });
  await openCeoTenure(db, sub._id, { holderId: characterId, ceoType: "character", turn });

  return { ok: true, ceoType: "character" };
}
