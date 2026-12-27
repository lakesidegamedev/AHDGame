import { ObjectId, type Db } from "mongodb";
import { badRequest, conflict, forbidden, notFound } from "@/lib/api/errors";
import type { Character } from "@/lib/db/types/character";
import type { PoliticalCorporationTarget } from "@/lib/db/types/politicalGroup";
import { politicalCorporationTargetsCollection } from "@/lib/db/repositories/politicalGroups";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { findPoliticalGroup } from "../access";
import { loadCountryPacContributionLaw } from "../contributionLaws";
import { loadPacPriceContext, pacLocalPerAnchor } from "../pricing";
import { anchorToLocalAmount, pacRulesForCountry } from "../rules/config";

export interface SetCorporationPoliticalTargetInput {
  corporationId: string;
  mode: "fixed" | "percent";
  amount?: number;
  percent?: number;
}

export async function setCorporationPoliticalTarget(
  db: Db,
  character: Character,
  groupId: ObjectId,
  input: SetCorporationPoliticalTargetInput
): Promise<{ target: PoliticalCorporationTarget }> {
  const group = await findPoliticalGroup(db, groupId);
  const rules = pacRulesForCountry(group.countryId);
  if (!rules.enabled) throw forbidden("Political groups are not enabled in this country.");
  const contributionLaw = await loadCountryPacContributionLaw(db, group.countryId);
  if (!contributionLaw.allowCorporatePacContributions) {
    throw forbidden(
      "Corporate contributions to political groups are prohibited under current national law."
    );
  }
  if (!ObjectId.isValid(input.corporationId)) throw badRequest("Invalid corporation id.");
  const corp = await corporationsCollection(db).findOne({ _id: new ObjectId(input.corporationId) });
  if (!corp) throw notFound("Corporation not found");
  if ((corp.ceoType ?? "character") !== "character" || !corp.ceoId.equals(character._id)) {
    throw forbidden("Only the corporation's player CEO can set its lobby target.");
  }
  if (corp.countryId !== group.countryId) {
    throw forbidden("Only domestic corporations may target a political group in this country.");
  }
  if (input.mode !== "fixed" && input.mode !== "percent") {
    throw badRequest("mode must be fixed or percent.");
  }
  const pricing = await loadPacPriceContext(db);
  const localPerAnchor = pacLocalPerAnchor(pricing, group.countryId);
  const maxLocal = anchorToLocalAmount(rules.corpTargetMaxAnchor, localPerAnchor);
  let amount = 0;
  let percent = 0;
  if (input.mode === "fixed") {
    if (!Number.isInteger(input.amount) || (input.amount ?? 0) <= 0) {
      throw badRequest("Fixed corporate targets need a whole positive per-turn amount.");
    }
    amount = input.amount!;
    if (amount > maxLocal) {
      throw badRequest(`Fixed corporate targets are capped at ${maxLocal} per turn.`);
    }
  } else {
    if (
      typeof input.percent !== "number" ||
      !Number.isFinite(input.percent) ||
      input.percent <= 0 ||
      input.percent > rules.corpTargetPercentCap
    ) {
      throw badRequest(
        `Percent corporate targets must be above 0 and at most ${(rules.corpTargetPercentCap * 100).toFixed(2)}% of cash.`
      );
    }
    percent = input.percent;
  }
  const now = new Date();
  await politicalCorporationTargetsCollection(db).updateOne(
    { corporationId: corp._id },
    {
      $set: {
        groupId: group._id,
        countryId: group.countryId,
        mode: input.mode,
        amount,
        percent,
        updatedAt: now,
      },
      $setOnInsert: {
        _id: new ObjectId(),
        corporationId: corp._id,
        createdByCharacterId: character._id,
        createdAt: now,
      },
    },
    { upsert: true }
  );
  const target = await politicalCorporationTargetsCollection(db).findOne({
    corporationId: corp._id,
  });
  if (!target) throw conflict("The corporate target could not be saved.");
  return { target };
}

export async function clearCorporationPoliticalTarget(
  db: Db,
  character: Character,
  groupId: ObjectId,
  corporationId: string
): Promise<{ cleared: boolean }> {
  const group = await findPoliticalGroup(db, groupId);
  if (!ObjectId.isValid(corporationId)) throw badRequest("Invalid corporation id.");
  const corp = await corporationsCollection(db).findOne({ _id: new ObjectId(corporationId) });
  if (!corp) throw notFound("Corporation not found");
  if ((corp.ceoType ?? "character") !== "character" || !corp.ceoId.equals(character._id)) {
    throw forbidden("Only the corporation's player CEO can clear its lobby target.");
  }
  const result = await politicalCorporationTargetsCollection(db).deleteOne({
    corporationId: corp._id,
    groupId: group._id,
  });
  return { cleared: result.deletedCount > 0 };
}
