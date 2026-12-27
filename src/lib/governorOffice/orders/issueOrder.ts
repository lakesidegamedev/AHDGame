import { withAtomicResult } from "@/lib/db/withAtomicResult";
import { fenceEconomicTurn } from "@/lib/api/withAtomicEconomicCommand";
import { afterCommit } from "@/lib/db/sessionDb";
import { clamp } from "@/lib/numeric/rules";
import type { Db, ObjectId } from "mongodb";
import { ObjectId as MongoObjectId } from "mongodb";
import type { GovernorExecutiveOrder } from "@/lib/db/types/governorExecutiveOrder";
import type { StatePolicy } from "@/lib/db/types/statePolicy";
import { type CountryId, getExecutiveOrderName } from "@/lib/constants/countries";
import {
  EXEC_ORDER_DURATION_TURNS,
  EXEC_ORDER_SLOT_CAP,
  EXEC_ORDER_AP_COST_PER_STEP,
  EXEC_ORDER_MAX_STEPS,
} from "@/lib/constants/governorOffice";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { generateOrderNews } from "@/lib/news";
import { ladderBounds } from "@/lib/legislature/policyLadder";
import { regionalDefaultLevel } from "@/lib/politicalLegislation/regionalDefaults";
import { isLegacyIncomeTax } from "@/lib/budget/incomeTaxCatalog";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import {
  currentTaxSliderRate,
  taxSliderNpcEconomic,
  taxSliderPolicyOptionId,
  taxSliderRateLabel,
} from "@/lib/politicalLegislation/taxSlider";
import { applyTaxRateChange } from "@/lib/legislation/enactTaxRate";
import {
  computeTaxOrderTargetRate,
  parseRateFromPolicyOptionId,
} from "@/lib/governorOffice/orders/rules/orderPreview";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { stateBudgetsCollection } from "@/lib/db/repositories/stateBudgets";
import { legislationTypesCollection } from "@/lib/db/repositories/legislationTypes";
import { statePoliciesCollection } from "@/lib/db/repositories/statePolicies";
import { governorExecutiveOrdersCollection } from "@/lib/db/repositories/governorExecutiveOrders";
import { governorOfficeStateCollection } from "@/lib/db/repositories/governorOfficeState";

export interface IssueOrderInput {
  countryId: CountryId;
  stateId: string;
  characterId: ObjectId;
  characterName: string;
  legislationTypeId: string;
  effectDirection: 1 | -1;
  /** Steps to shift (1 or 2). Defaults to 1 when omitted. */
  steps?: 1 | 2;
  /**
   * Policy scope this order targets. State governor's orders use "state"
   * (default); president's federal orders use "national". Drives the
   * scope written on the StatePolicy upsert when no prior policy row exists.
   */
  scope?: "state" | "national";
  /**
   * Admin override — bypasses AP cost. Routes must verify the caller is
   * actually an admin before passing this through.
   */
  adminOverride?: boolean;
}

export interface IssueOrderResult {
  status: number;
  body: {
    orderId?: string;
    error?: string;
    policyOptionIndexAfter?: number;
    taxRateAfter?: number;
    expiresAtTurn?: number;
  };
}

/**
 * Issue an executive order — a time-bounded state-policy nudge that shifts
 * the underlying StatePolicy by ±1 for EXEC_ORDER_DURATION_TURNS turns or
 * until rescinded / superseded.
 */
async function issueOrderInTransaction(db: Db, input: IssueOrderInput): Promise<IssueOrderResult> {
  const now = new Date();
  const currentTurn = await getCurrentTurn(db);
  const { countryId, stateId, characterId, characterName, legislationTypeId, effectDirection } =
    input;
  const steps = (input.steps ?? 1) as 1 | 2;
  const scope = input.scope ?? "state";
  const adminOverride = input.adminOverride === true;
  if (steps !== 1 && steps !== 2) {
    return { status: 400, body: { error: "Invalid step count." } };
  }
  if (steps > EXEC_ORDER_MAX_STEPS) {
    return { status: 400, body: { error: "Step count exceeds maximum." } };
  }
  const apCost = adminOverride ? 0 : steps * EXEC_ORDER_AP_COST_PER_STEP;

  if (!adminOverride) {
    const officeState = await governorOfficeStateCollection(db).findOne({ countryId, stateId });
    if (!officeState || officeState.gubernatorialActions < apCost) {
      return { status: 400, body: { error: "Insufficient office action points." } };
    }
  }

  const activeOrders = await governorExecutiveOrdersCollection(db)
    .find({ countryId, stateId, status: "active" })
    .toArray();
  if (activeOrders.length >= EXEC_ORDER_SLOT_CAP) {
    return { status: 400, body: { error: "Both executive-order slots are in use." } };
  }
  if (activeOrders.some((o) => o.legislationTypeId === legislationTypeId)) {
    return { status: 409, body: { error: "An active order already exists for this policy." } };
  }

  const priorPolicy = await statePoliciesCollection(db).findOne({ stateId, legislationTypeId });

  // The ladder's bounds come from THIS type's option set, not the 7-option
  // (0–6) shape most types happen to have. A three-option type like the state
  // redistricting authority act has no index 3 to default to and no index 6 to
  // clamp at, so the old constants let an order write a policyOptionIndex no
  // option exists at — which downstream readers then silently reinterpret
  // (redistricting caps clamp an out-of-range index back to the centre, so the
  // order claims one authority while the map enforces another). billEnactment
  // fixed the same class of bug on the bill path; this is the order path.
  // A type with no options ladder keeps the legacy 0–6 behaviour.
  const legType = await legislationTypesCollection(db).findOne({ _id: legislationTypeId });
  if (!legType) {
    return { status: 400, body: { error: "Unknown legislation type." } };
  }
  if (legType.countryScope && legType.countryScope !== countryId.toLowerCase()) {
    return { status: 400, body: { error: "This policy does not apply to this country." } };
  }
  if (
    legType.allowedScope
      ? legType.allowedScope !== "both" && legType.allowedScope !== scope
      : legType.nationalOnly && scope !== "national"
  ) {
    return { status: 400, body: { error: "This policy cannot be ordered at this scope." } };
  }
  if (isLegacyIncomeTax(legType)) {
    return {
      status: 400,
      body: { error: "Choose a separate low, medium, or high income-tax policy." },
    };
  }

  let before = 0;
  let after = 0;
  let resolvedPolicyOptionId = priorPolicy?.policyOptionId ?? "order-shift";
  let resolvedEconomic = priorPolicy?.economic ?? 0;
  let resolvedSocial = priorPolicy?.social ?? 0;
  let taxRateBefore: number | undefined;
  let taxRateAfter: number | undefined;
  let policyOptionIdBefore = priorPolicy?.policyOptionId;
  let newsNameBefore: string | null = null;
  let newsNameAfter: string | null = null;

  if (legType?.taxSlider) {
    const slider = legType.taxSlider;
    const expectedSliderScope = scope === "national" ? "federal" : "state";
    if (slider.scope !== expectedSliderScope) {
      return {
        status: 400,
        body: { error: "This tax policy cannot be changed by an order at this scope." },
      };
    }

    let liveRate: number;
    if (slider.scope === "state") {
      const stateBudget = await stateBudgetsCollection(db).findOne(
        { _id: stateId, countryId: countryId.toUpperCase() as CountryId },
        { projection: { taxRates: 1 } }
      );
      if (stateBudget?.taxRates) {
        liveRate = currentTaxSliderRate(slider, stateBudget.taxRates);
      } else {
        liveRate = parseRateFromPolicyOptionId(priorPolicy?.policyOptionId) ?? slider.baselineRate;
      }
    } else {
      const budget = await federalBudgetCollection(db).findOne(
        { _id: getNationalBudgetId(countryId) },
        { projection: { taxRates: 1 } }
      );
      liveRate = currentTaxSliderRate(slider, budget?.taxRates);
    }

    const computed = computeTaxOrderTargetRate(slider, liveRate, effectDirection, steps);
    if (computed.noOp) {
      return {
        status: 400,
        body: { error: "Order would have no effect (clamped at tax rate boundary)." },
      };
    }
    if (computed.clamped) {
      return {
        status: 400,
        body: {
          error: "Order would clamp at tax rate boundary — pick 1 step instead.",
        },
      };
    }

    taxRateBefore = computed.beforeRate;
    taxRateAfter = computed.afterRate;
    policyOptionIdBefore = priorPolicy?.policyOptionId ?? taxSliderPolicyOptionId(taxRateBefore);
    resolvedPolicyOptionId = taxSliderPolicyOptionId(taxRateAfter);
    resolvedEconomic = taxSliderNpcEconomic(slider, taxRateBefore, taxRateAfter);
    resolvedSocial = 0;
    before = priorPolicy?.policyOptionIndex ?? 0;
    after = before;
    newsNameBefore = taxSliderRateLabel(taxRateBefore);
    newsNameAfter = taxSliderRateLabel(taxRateAfter);
  } else {
    const { maxIndex, centerIndex } = ladderBounds(legType?.policyOptions?.length);
    // A region with no row for a new-generation `both` law sits at level 0, which
    // is what getEnactedLevel reports to the engine and what
    // /api/game/current-policies now reports to IssueOrderModal. Falling straight
    // through to the ladder centre made this write a level the region never had —
    // and disagree with the step the player was shown before they confirmed.
    // National scope keeps the centre: those rows ARE seeded, so a missing one
    // means something else is wrong and must not be quietly rewritten to 0.
    const regionalDefault = scope === "state" ? regionalDefaultLevel(legislationTypeId) : undefined;
    before = clamp(priorPolicy?.policyOptionIndex ?? regionalDefault ?? centerIndex, 0, maxIndex);
    const desired = before + effectDirection * steps;
    after = clamp(desired, 0, maxIndex);
    if (after === before) {
      return {
        status: 400,
        body: { error: "Order would have no effect (clamped at policy boundary)." },
      };
    }
    if (after !== desired) {
      return {
        status: 400,
        body: {
          error: `Order would clamp at policy boundary — pick ${Math.abs(after - before)} step(s) instead.`,
        },
      };
    }

    // The real policyOption at the new index, so the upsert writes a valid id and
    // axis values rather than sentinels. Falls back to the prior values if the
    // LegislationType row is missing policy options.
    const priorOption = legType?.policyOptions?.[before];
    const newOption = legType?.policyOptions?.[after];
    resolvedPolicyOptionId = newOption?.id ?? priorPolicy?.policyOptionId ?? "order-shift";
    resolvedEconomic = newOption?.economic ?? priorPolicy?.economic ?? 0;
    resolvedSocial = newOption?.social ?? priorPolicy?.social ?? 0;
    newsNameBefore = priorOption?.name ?? null;
    newsNameAfter = newOption?.name ?? null;
    if (legType?.taxRateChange && newOption?.rate !== undefined) {
      if (priorOption?.rate === undefined) {
        return {
          status: 400,
          body: { error: "Cannot issue temporary tax order without a prior rate snapshot." },
        };
      }
      taxRateBefore = priorOption.rate;
      taxRateAfter = newOption.rate;
    }
  }

  const orderId = new MongoObjectId();
  const order: GovernorExecutiveOrder = {
    _id: orderId,
    countryId,
    stateId,
    issuedByCharacterId: characterId,
    issuedByName: characterName,
    legislationTypeId,
    effectDirection,
    steps,
    policyOptionIndexBefore: before,
    policyOptionIndexAfter: after,
    ...(taxRateBefore !== undefined ? { taxRateBefore } : {}),
    ...(taxRateAfter !== undefined ? { taxRateAfter } : {}),
    ...(policyOptionIdBefore ? { policyOptionIdBefore } : {}),
    economicBefore: priorPolicy?.economic ?? 0,
    socialBefore: priorPolicy?.social ?? 0,
    issuedAtTurn: currentTurn,
    expiresAtTurn: currentTurn + EXEC_ORDER_DURATION_TURNS,
    status: "active",
    ...(adminOverride ? { adminProposed: true } : {}),
    createdAt: now,
    updatedAt: now,
  };
  await governorExecutiveOrdersCollection(db).insertOne(order);

  // Write the new option's axis values so consumers that match by
  // (economic, social) — like the State Policy page — display the correct
  // option name. The before-snapshot lives on the order doc for revert.
  const policyDoc: Partial<StatePolicy> = {
    stateId,
    legislationTypeId,
    policyOptionIndex: after,
    policyOptionId: resolvedPolicyOptionId,
    enactedAt: now,
    enactedTurn: currentTurn,
    enactedBy: { kind: "order", id: orderId },
    economic: resolvedEconomic,
    social: resolvedSocial,
    effectDirection: effectDirection as number,
    scope: priorPolicy?.scope ?? scope,
  };
  await statePoliciesCollection(db).updateOne(
    { stateId, legislationTypeId },
    {
      $set: policyDoc,
      $unset: { enactedByBillId: "" },
    },
    { upsert: true }
  );

  if (legType && taxRateAfter !== undefined && (legType.taxSlider || legType.taxRateChange)) {
    await applyTaxRateChange(db, legType, taxRateAfter, stateId, 0, countryId);
  }

  if (!adminOverride) {
    const spent = await governorOfficeStateCollection(db).updateOne(
      { countryId, stateId, gubernatorialActions: { $gte: apCost } },
      { $inc: { gubernatorialActions: -apCost }, $set: { updatedAt: now } }
    );
    if (spent.matchedCount !== 1)
      return {
        status: 409,
        body: { error: "Office action points changed. Refresh and try again." },
      };
  }

  // Publish only after the paid policy is durable.
  await afterCommit(db, async () => {
    // Post to the news wire. Best-effort — never abort the issuance over a news
    // failure. The Discord bot's pull-based news endpoint surfaces these in the
    // "executive" category alongside addresses.
    try {
      const isNational = scope === "national";
      // Order name follows the country's government type at BOTH scopes —
      // a UK FM issues an "Order in Council" not an "Executive Order".
      await generateOrderNews({
        scope: isNational ? "national" : "state",
        orderName: getExecutiveOrderName(countryId),
        legislationTypeName: legType?.name ?? legislationTypeId,
        policyOptionNameBefore: newsNameBefore,
        policyOptionNameAfter: newsNameAfter,
        issuedByName: characterName,
        countryId,
        ...(isNational ? {} : { state: stateId }),
      });
    } catch {
      // Swallow — news is non-critical for the issuance flow.
    }
  });
  return {
    status: 200,
    body: {
      orderId: orderId.toString(),
      policyOptionIndexAfter: after,
      ...(taxRateAfter !== undefined ? { taxRateAfter } : {}),
      expiresAtTurn: order.expiresAtTurn,
    },
  };
}

export async function issueOrder(db: Db, input: IssueOrderInput): Promise<IssueOrderResult> {
  const settled = await withAtomicResult(db, async (db) => {
    const refusal = await fenceEconomicTurn(db);
    if (refusal)
      return { ok: false, result: { status: refusal.status, body: { error: refusal.error } } };
    const result = await issueOrderInTransaction(db, input);
    return { ok: result.status < 400, result };
  });
  return settled.result;
}
