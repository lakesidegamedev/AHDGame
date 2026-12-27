import { usesNationalOmnibus } from "@/lib/appropriations/rules/countryBudgetProfile";
import { resolveAppropriationsStartTurn } from "@/lib/appropriations/runtimeFlag";
import { supplyDocketUrl } from "@/lib/appropriations/docketView";
/**
 * National budget authoring.
 * The US and Canada table departmental appropriations. The UK tables a package of tax and program measures.
 *
 * GET  /api/country/[code]/budget -> current fiscal-year draft + tax levers +
 *      spending categories + whether the caller is the Chancellor.
 * POST /api/country/[code]/budget  body { taxRates, programLevels, action }
 *      action "save" -> draft; "table" -> validate, table, and create the
 *      vote-vehicle bill so the Commons votes on it.
 *
 * The Chancellor may author. The Prime Minister acts when that office is vacant.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/mongodb";
import { requireHumanSessionWithCharacter } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse, statusResponse } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { parseJsonBody } from "@/lib/api/validate";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { getCachedGameStateCore } from "@/lib/gameState";
import { STARTING_YEAR, TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { calculateFiscalYear } from "@/lib/budget/fiscalYear";
import { UK_LAWS } from "@/lib/countries/uk/data/ukLaws";
import { getCatalog } from "@/lib/politicalLegislation/catalog";
import { currentTaxSliderRate } from "@/lib/politicalLegislation/taxSlider";
import { getCabinetMembersCollection } from "@/lib/db/collections/cabinetMembers";
import { getGovernmentFormationsCollection } from "@/lib/db/collections/governmentFormation";
import { getEnactedLevels } from "@/lib/politicalLegislation/enactedLevels";
import {
  getBudgetForFiscalYear,
  upsertBudgetDraft,
  compileAndTableBudget,
} from "@/lib/countries/uk/db/budgets";
import { validateBudget } from "@/lib/countries/uk/budget/budgetValidation";
import {
  previewAnnualBudget,
  resolveAnnualBudgetAuthority,
} from "@/lib/countries/uk/budget/annualBudget";
import type { FederalBudget } from "@/lib/db/types/budget";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { billsCollection } from "@/lib/db/repositories/bills";
import { isAnnualAppropriationCountry } from "@/lib/budget/rules/annualAppropriations";
import { readAnnualAppropriations, tableAnnualAppropriations } from "./annualAppropriations";

const CHANCELLOR_POSITION_ID = "chancellor";

const bodySchema = z.object({
  taxRates: z.record(z.string(), z.number()),
  programLevels: z.record(z.string(), z.number().int().min(0).max(4)),
  action: z.enum(["preview", "save", "table"]).optional().default("save"),
});

/**
 * Tax levers come from the catalog rather than the raw law book: the catalog
 * expands the consolidated income-tax law into separate low, middle and high
 * income-tax and capital-gains levers, and those expanded ids are what the
 * Budget compiler can turn into provisions.
 */
const TAX_LEVERS = getCatalog("UK")
  .filter((l) => l.kind === "tax" && l.taxPolicy)
  .map((l) => ({
    id: l.id,
    label: l.title ?? l.id,
    taxType: l.taxPolicy!.taxType,
    minRate: l.taxPolicy!.minRate ?? 0,
    maxRate: l.taxPolicy!.maxRate ?? 100,
    step: l.taxPolicy!.step ?? 1,
    baselineRate: l.taxPolicy!.baselineRate,
  }));

const PROGRAM_LEVERS = UK_LAWS.filter(
  (law) => law.kind !== "tax" && law.allowedScope !== "regional"
).map((law) => ({
  id: law.id,
  label: law.title,
  category: law.category,
  levels:
    law.levels?.map((level, index) => ({
      level: index,
      label: level.name,
      description: level.description,
    })) ?? [],
}));

async function resolveFiscalYear(db: Awaited<ReturnType<typeof getDb>>): Promise<number> {
  const gameState = await getCachedGameStateCore(db);
  const currentTurn = gameState?.currentTurn ?? 1;
  const startingYear = gameState?.startingYear ?? STARTING_YEAR;
  const currentYear =
    gameState?.currentYear ?? startingYear + Math.floor((currentTurn - 1) / TURNS_PER_YEAR);
  return calculateFiscalYear(currentYear, currentTurn);
}

async function resolveContext(request: Request, code: string) {
  const countryId = code.toUpperCase() as CountryId;
  if (!COUNTRY_CONFIGS[countryId]) {
    return { error: errorResponse(400, "Invalid country") };
  }
  if (!countryHasFeature("ukApi", countryId)) {
    return { error: errorResponse(400, "The Budget is UK-only") };
  }
  const auth = await requireHumanSessionWithCharacter(request);
  if (!auth.ok) return { error: auth.response };

  const db = await getDb();
  const [chancellor, government] = await Promise.all([
    getCabinetMembersCollection(db).findOne({ countryId, positionId: CHANCELLOR_POSITION_ID }),
    getGovernmentFormationsCollection(db).findOne({ _id: countryId }),
  ]);
  const authority = resolveAnnualBudgetAuthority(
    auth.user.character._id.toString(),
    chancellor?.characterId?.toString() ?? null,
    government?.pmCharacterId?.toString() ?? null
  );
  const fiscalYear = await resolveFiscalYear(db);
  return {
    db,
    countryId,
    fiscalYear,
    isChancellor: authority === "chancellor",
    isActingChancellor: authority === "acting_pm",
    chancellorVacant: !chancellor?.characterId,
    character: auth.user.character,
  };
}

export async function GET(request: Request, { params }: { params: Promise<{ code: string }> }) {
  try {
    const { code } = await params;
    const country = code.toUpperCase();
    if (isAnnualAppropriationCountry(country)) return await readAnnualAppropriations(country);
    const ctx = await resolveContext(request, code);
    if ("error" in ctx) return ctx.error;

    const [budget, federalBudget, enactedLevels, voteBill] = await Promise.all([
      getBudgetForFiscalYear(ctx.db, ctx.fiscalYear),
      federalBudgetCollection(ctx.db).findOne<
        FederalBudget & { taxRates: Record<string, number | undefined> }
      >({ _id: "UK" }),
      getEnactedLevels(ctx.db, "UK"),
      billsCollection(ctx.db)
        .find(
          {
            countryId: "UK",
            category: "budget",
            budgetFiscalYear: ctx.fiscalYear,
            status: { $ne: "withdrawn" },
          },
          {
            projection: {
              status: 1,
              votesFor: 1,
              votesAgainst: 1,
              votesAbstain: 1,
              votingEndsAt: 1,
              votingEndsOnTurn: 1,
              proposedTurn: 1,
            },
            sort: { proposedAt: -1, _id: -1 },
            limit: 1,
          }
        )
        .toArray()
        .then((bills) => bills[0] ?? null),
    ]);
    return NextResponse.json({
      fiscalYear: ctx.fiscalYear,
      isChancellor: ctx.isChancellor,
      isActingChancellor: ctx.isActingChancellor,
      canAuthor: ctx.isChancellor || ctx.isActingChancellor,
      chancellorVacant: ctx.chancellorVacant,
      taxLevers: TAX_LEVERS.map((lever) => ({
        id: lever.id,
        label: lever.label,
        taxType: lever.taxType,
        minRate: lever.minRate,
        maxRate: lever.maxRate,
        step: lever.step,
        currentRate: currentTaxSliderRate(lever, federalBudget?.taxRates),
      })),
      programLevers: PROGRAM_LEVERS.map((lever) => ({
        ...lever,
        currentLevel: enactedLevels.get(lever.id) ?? 0,
      })),
      currentFiscal: federalBudget
        ? {
            basis: "stored-federal-budget",
            revenue: federalBudget.revenue.total,
            spending: federalBudget.spending.total,
            gdp: federalBudget.gdp,
            debtPrincipal: federalBudget.debt.principal,
          }
        : null,
      budget: budget
        ? {
            status: budget.status,
            taxRates: budget.taxRates,
            programLevels: budget.programLevels ?? {},
          }
        : null,
      voteBill: voteBill
        ? {
            id: voteBill._id.toString(),
            status: voteBill.status,
            votesFor: voteBill.votesFor ?? 0,
            votesAgainst: voteBill.votesAgainst ?? 0,
            votesAbstain: voteBill.votesAbstain ?? 0,
            votingEndsAt: voteBill.votingEndsAt?.toISOString() ?? null,
            votingEndsOnTurn: voteBill.votingEndsOnTurn ?? null,
          }
        : null,
    });
  } catch (err) {
    return handleRouteError(err);
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ code: string }> }) {
  try {
    const { code } = await params;
    const country = code.toUpperCase();
    if (
      usesNationalOmnibus({ countryId: country }) &&
      (await resolveAppropriationsStartTurn()) !== null
    ) {
      return errorResponse(
        409,
        `File the national budget in the voting docket at ${supplyDocketUrl(country)}.`
      );
    }
    if (isAnnualAppropriationCountry(country))
      return await tableAnnualAppropriations(request, country);
    const ctx = await resolveContext(request, code);
    if ("error" in ctx) return ctx.error;

    const rl = checkRateLimit(`api/country/[code]/budget:${String(ctx.character._id)}`, 20, 60000);
    if (!rl.ok) return rateLimitResponse(rl.retryAfter);

    if (!ctx.isChancellor && !ctx.isActingChancellor) {
      return errorResponse(
        403,
        "Only the Chancellor, or the Prime Minister while that office is vacant, can author the Budget"
      );
    }

    const parsed = await parseJsonBody(request, bodySchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }
    const { taxRates, programLevels, action } = parsed.data;

    const valid = validateBudget({ taxRates, programLevels });
    if (!valid.ok) return errorResponse(400, valid.error);

    if (action === "preview") {
      const preview = await previewAnnualBudget(ctx.db, { taxRates, programLevels });
      return statusResponse(preview.ok ? 200 : 400, preview);
    }

    const now = new Date();
    const draftInput = {
      fiscalYear: ctx.fiscalYear,
      chancellorCharacterId: ctx.character._id,
      taxRates,
      programLevels,
      now,
    };
    if (action === "table") {
      const tabled = await compileAndTableBudget(ctx.db, {
        ...draftInput,
        chancellorName: ctx.character.name,
        chancellorParty: ctx.character.party != null ? String(ctx.character.party) : null,
      });
      if (!tabled.ok) return errorResponse(tabled.status ?? 400, tabled.error);
      return NextResponse.json({
        ok: true,
        tabled: true,
        billId: tabled.billId?.toString() ?? null,
      });
    }

    const draft = await upsertBudgetDraft(ctx.db, draftInput);
    if (!draft.ok) return errorResponse(409, draft.error);
    return NextResponse.json({ ok: true, tabled: false });
  } catch (err) {
    return handleRouteError(err);
  }
}
