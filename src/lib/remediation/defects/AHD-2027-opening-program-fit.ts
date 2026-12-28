// 2027 law books priced on older anchors.
//
// Germany, the UK, Japan and China collected full 2027 taxes while their laws
// charged for part of a government, or in China for too much of one. New worlds
// fit the book at founding. This gives a young world the same fit, once.
//
// A world past its second year is refused: by then governments have planned
// around the figures they were given.

import type { Db } from "mongodb";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import { fitOpeningProgramBook, fittedLawTypes } from "@/lib/budget/openingProgramFit";
import { FITTED_2027_COUNTRIES } from "@/lib/budget/rules/openingProgramFit";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { getGameStateCollection } from "@/lib/db/collections/gameState";
import { enactedLawsCollection } from "@/lib/db/repositories/enactedLaws";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import type { Defect, DetectResult, HealPlan, HealResult, VerifyResult } from "../types";

type FittedCountry = (typeof FITTED_2027_COUNTRIES)[number];

const MAX_WORLD_AGE_TURNS = TURNS_PER_YEAR * 2;

async function scan(db: Db): Promise<{ countries: FittedCountry[]; notes: string[] }> {
  const state = await (await getGameStateCollection(db)).findOne({ _id: "current" });
  if (state?.preset !== "2027-default") return { countries: [], notes: ["not a 2027 world"] };
  if ((state.currentTurn ?? 0) > MAX_WORLD_AGE_TURNS)
    return { countries: [], notes: ["world is past its second year and keeps its budgets"] };
  const budgets = await federalBudgetCollection(db)
    .find(
      {
        _id: { $in: FITTED_2027_COUNTRIES.map((id) => getNationalBudgetId(id)) },
        programCostScaleByCategoryBaseline: { $exists: false },
      },
      { projection: { _id: 1 } }
    )
    .toArray();
  const unfitted = new Set(budgets.map((b) => String(b._id)));
  return {
    countries: FITTED_2027_COUNTRIES.filter((id) => unfitted.has(getNationalBudgetId(id))),
    notes: [],
  };
}

async function detect(db: Db): Promise<DetectResult> {
  const { countries, notes } = await scan(db);
  return { affected: countries.length, sample: countries, notes };
}

async function plan(db: Db): Promise<HealPlan> {
  const { countries, notes } = await scan(db);
  const laws = await enactedLawsCollection(db)
    .find({ countryId: { $in: countries }, scope: "national" }, { projection: { _id: 1 } })
    .toArray();
  return {
    affected: countries.length,
    touched: [
      { collection: "federalBudget", ids: countries.map((id) => getNationalBudgetId(id)) },
      { collection: "enactedLaws", ids: laws.map((law) => String(law._id)) },
      {
        collection: "legislationTypes",
        ids: countries.flatMap((id) => fittedLawTypes(id).map((law) => law.id)),
      },
    ],
    moneyDelta: 0,
    summary: `fit opening law costs to income in ${countries.join(", ") || "no country"}`,
    notes: [...notes, "changes yearly spending rates only; no balance moves"],
    payload: countries,
  };
}

async function apply(db: Db, healPlan: HealPlan): Promise<HealResult> {
  const approved = new Set(healPlan.payload as FittedCountry[]);
  const countries = (await scan(db)).countries.filter((id) => approved.has(id));
  const fitted: FittedCountry[] = [];
  for (const id of countries) if (await fitOpeningProgramBook(db, id)) fitted.push(id);
  return {
    documentsScanned: countries.length,
    documentsUpdated: fitted.length,
    notes: fitted.map((id) => `${id}: law costs fitted to income`),
  };
}

async function verify(db: Db): Promise<VerifyResult> {
  const { countries, notes } = await scan(db);
  return {
    ok: countries.length === 0,
    remaining: countries.length,
    notes: notes.length > 0 ? notes : ["every fitted country prices its laws for 2027"],
  };
}

export const defect: Defect = {
  id: "AHD-2027-opening-program-fit",
  title: "2027 law books priced on older anchors",
  severity: "P2",
  codeFix: { pr: 10278, mergedTo: "development" },
  seedFix: { status: "fixed", files: ["src/lib/admin/seed/seedPoliticalLegislation.ts"] },
  envs: ["dev", "sandbox", "prod"],
  idempotent: true,
  guards: ["turn-lock-free", "max-affected:4"],
  detect,
  plan,
  apply,
  verify,
};
