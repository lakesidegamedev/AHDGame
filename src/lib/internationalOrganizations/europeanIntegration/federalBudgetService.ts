/** Settles each federal union's common budget once a turn, treasury to treasury. */
import type { Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { CurrencyCode } from "@/lib/constants/currencies";
import type { BankingTransition } from "@/lib/banking/rules/boundary";
import {
  GDP_MILLIONS_TO_USD,
  ORG_DUES_TURNS_PER_YEAR,
} from "@/lib/constants/internationalOrganizations";
import { settleTransition } from "@/lib/banking/settlementJournal";
import { treasuryPaymentWitness } from "@/lib/budget/treasuryPaymentWitness";
import { gdpToAnchor } from "@/lib/currency/gdpAnchorRate";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { statesCollection } from "@/lib/db/repositories/states";
import { aggregateNationalGdp } from "@/lib/utils/nationalGdp";
import { cashCreditLegTarget, cashDebitLegTarget } from "@/lib/resetFinance/treasuryTarget";
import { withTurnValueSettlement } from "@/lib/turn/withTurnValueSettlement";
import {
  loadOrganizationCashContext,
  organizationTreasuryLocalPerAnchor,
  type OrganizationCashContext,
} from "../cashLedger";
import { integratesByTreaty, loadIntegrationLadder } from "./ladderService";
import { federalTransfers } from "./rules/federalBudget";
import { TREATY_BLOCS, poolingSince, type TreatyBloc } from "./rules/integrationLadder";

interface FederalShare {
  countryId: CountryId;
  budgetId: unknown;
  /** Signed, in the member's own currency: negative pays in. */
  amountLocal: number;
  currencyCode: CurrencyCode;
  localPerAnchor: number;
}

async function quoteFederalShares(
  db: Db,
  members: readonly CountryId[],
  context: OrganizationCashContext
): Promise<FederalShare[]> {
  const [treasuries, regions] = await Promise.all([
    federalBudgetCollection(db)
      .find(
        { countryId: { $in: [...members] } },
        { projection: { countryId: 1, treasuryCashLocal: 1 } }
      )
      .toArray(),
    statesCollection(db)
      .find({ countryId: { $in: [...members] } })
      .project<{ countryId: CountryId; gdp?: number; population: number }>({
        countryId: 1,
        gdp: 1,
        population: 1,
      })
      .toArray(),
  ]);
  const accounts = new Map(
    treasuries.map((row) => {
      const countryId = row.countryId as CountryId;
      const reset = context.resetTreasuryTargets?.get(countryId);
      return [
        countryId,
        {
          budgetId: row._id,
          localPerAnchor: organizationTreasuryLocalPerAnchor(context, countryId),
          cashLocal: reset?.cashLocal ?? row.treasuryCashLocal ?? 0,
        },
      ];
    })
  );
  const transfers = federalTransfers(
    [...accounts].map(([countryId, { cashLocal, localPerAnchor }]) => {
      const own = regions.filter((region) => region.countryId === countryId);
      const gdpMillions = gdpToAnchor(
        aggregateNationalGdp(own).gdpMillions,
        countryId,
        context.preset
      );
      return {
        countryId,
        gdpAnnual: gdpMillions * GDP_MILLIONS_TO_USD,
        population: own.reduce((sum, region) => sum + region.population, 0),
        cash: cashLocal / localPerAnchor,
      };
    }),
    ORG_DUES_TURNS_PER_YEAR
  );
  return [...transfers].flatMap(([id, amount]) => {
    const countryId = id as CountryId;
    const { budgetId, localPerAnchor } = accounts.get(countryId)!;
    const amountLocal = amount * localPerAnchor;
    if (amountLocal === 0) return [];
    return [
      {
        countryId,
        budgetId,
        amountLocal,
        currencyCode: context.budgetCurrencies.get(countryId) ?? "USD",
        localPerAnchor,
      },
    ];
  });
}

function federalSettlement(
  bloc: TreatyBloc,
  shares: readonly FederalShare[],
  context: OrganizationCashContext
): BankingTransition {
  const key = `federal-budget:${context.turn}:${bloc}`;
  const now = new Date();
  const legs: BankingTransition["legs"] = [];
  const projections: NonNullable<BankingTransition["projections"]> = [];
  for (const { countryId, budgetId, amountLocal, currencyCode, localPerAnchor } of shares) {
    const incoming = amountLocal > 0;
    const amount = Math.abs(amountLocal);
    const owner = { _id: budgetId, countryId };
    const target = incoming
      ? cashCreditLegTarget(context.resetTreasuryTargets, countryId, owner)
      : cashDebitLegTarget(context.resetTreasuryTargets, countryId, owner, amount);
    legs.push({
      kind: incoming ? "credit" : "debit",
      amount,
      valuation: { currencyCode, localPerAnchor },
      collection: target.collection,
      filter: target.filter,
      path: target.path,
      note: incoming ? "Draw on the federal budget" : "Pay into the federal budget",
    });
    const signedPositionOwned = target.collection === "federalBudget";
    if (signedPositionOwned) {
      projections.push({
        collection: "federalBudget",
        filter: { countryId },
        update: { $inc: { treasuryBalance: amountLocal } },
        note: "Update signed fiscal position after the federal budget",
      });
    }
    if (context.ledgerShadowEnabled) {
      projections.push(
        ...treasuryPaymentWitness({
          key: `${key}:${countryId}`,
          country: countryId,
          currency: currencyCode,
          amount,
          rate: localPerAnchor,
          turn: context.ledgerTurn ?? context.turn,
          signedPositionOwned,
          incoming,
          reason: "organization_fund_cash",
          txType: "org_cash",
          now,
        })
      );
    }
  }
  return {
    key,
    kind: "federal_budget",
    turn: context.turn,
    currency: "USD",
    legs,
    projections,
    event: {
      kind: "monetary.executed",
      command: "european.federal_budget.settle",
      amount: shares.reduce(
        (sum, share) => sum + Math.max(0, share.amountLocal / share.localPerAnchor),
        0
      ),
    },
  };
}

/** Resolves to how many members paid or received. */
export async function settleFederalBudgets(
  db: Db,
  turn: number,
  preset: string | null | undefined
): Promise<number> {
  if (!integratesByTreaty(preset)) return 0;
  const world = await loadIntegrationLadder(db);
  if (!world) return 0;
  const unions = TREATY_BLOCS.map((bloc) => ({
    bloc,
    members: [...poolingSince(world.ladder, "federal_budget", bloc).keys()] as CountryId[],
  })).filter(({ members }) => members.length > 1);
  if (unions.length === 0) return 0;
  return withTurnValueSettlement(db, "european-federal-budget", turn, async (tx) => {
    // Dues have already been taken this turn, so cash is read again here.
    const context = await loadOrganizationCashContext(tx, turn);
    if (!context?.treasuryCashLedgerEnabled) return 0;
    let settled = 0;
    for (const { bloc, members } of unions) {
      const shares = await quoteFederalShares(tx, members, context);
      if (shares.length === 0) continue;
      const result = await settleTransition(tx, federalSettlement(bloc, shares, context));
      if (result.error) throw new Error(result.error);
      settled += shares.length;
    }
    return settled;
  });
}

export interface FederalBudgetPosition {
  bloc: TreatyBloc;
  /** Signed, in the country's own currency: negative pays in. */
  perTurn: number;
}

/** What the common budget would move for one country next turn, for its budget page. */
export async function loadFederalBudgetPosition(
  db: Db,
  countryId: CountryId,
  preset: string | null | undefined
): Promise<FederalBudgetPosition | null> {
  if (!integratesByTreaty(preset)) return null;
  const world = await loadIntegrationLadder(db);
  if (!world) return null;
  for (const bloc of TREATY_BLOCS) {
    const members = [...poolingSince(world.ladder, "federal_budget", bloc).keys()] as CountryId[];
    if (!members.includes(countryId)) continue;
    const context = await loadOrganizationCashContext(db, world.turn);
    if (!context?.treasuryCashLedgerEnabled) return null;
    const shares = await quoteFederalShares(db, members, context);
    const own = shares.find((share) => share.countryId === countryId);
    return { bloc, perTurn: own?.amountLocal ?? 0 };
  }
  return null;
}
