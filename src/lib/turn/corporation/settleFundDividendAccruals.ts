import { withTurnValueSettlement } from "@/lib/turn/withTurnValueSettlement";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import type { Db } from "mongodb";
import { workerConfig } from "@/lib/config/worker";
import type { Corporation, TxThresholds } from "@/lib/db/types";
import type { CurrencyCode } from "@/lib/constants/currencies";

type FundDividendAccruals =
  import("@/lib/indexFunds/dividendPassThrough").FundDividendAccrualInput[];

export async function settleFundDividendAccruals(
  db: Db,
  fundDividendAccruals: FundDividendAccruals,
  turn: number | undefined,
  preloaded?: {
    forexEnabled: boolean;
    exchangeRatesByCurrency: ReadonlyMap<CurrencyCode, number>;
    corpById: ReadonlyMap<string, Corporation>;
    thresholds: TxThresholds;
    onNonCharacterTxTask?: (task: Promise<void>) => void;
  }
): Promise<void> {
  if (fundDividendAccruals.length === 0) return;
  const settledTurn = turn ?? (await getCurrentTurn(db));
  const batchEnabled = workerConfig.batchFundDividends() !== "off";
  const { referenceContext, nppById } = batchEnabled
    ? await import("@/lib/indexFunds/dividendPassThrough").then(async (module) => {
        const [referenceContext, nppById] = await Promise.all([
          module.loadFundDividendIncomeContext(db, fundDividendAccruals, settledTurn),
          module.loadFundDividendNppCountries(db, fundDividendAccruals),
        ]);
        return { referenceContext, nppById };
      })
    : { referenceContext: undefined, nppById: undefined };
  return withTurnValueSettlement(db, "fund-dividends", settledTurn, async (db) => {
    if (fundDividendAccruals.length > 0) {
      if (batchEnabled) {
        const { processIndexFundDividendsBatch } =
          await import("@/lib/indexFunds/dividendPassThrough");
        await processIndexFundDividendsBatch(db, fundDividendAccruals, {
          turn: settledTurn,
          ...preloaded,
          referenceContext,
          nppById,
        });
      } else {
        const { processIndexFundDividend } = await import("@/lib/indexFunds/dividendPassThrough");
        const { getFundById, listFundPositions } = await import("@/lib/indexFunds/fundQueries");
        type FundDividendPrefetch = NonNullable<
          NonNullable<Parameters<typeof processIndexFundDividend>[5]>["prefetch"]
        >;
        const accrualsByFund = new Map<
          string,
          {
            fundId: (typeof fundDividendAccruals)[number]["fundId"];
            list: typeof fundDividendAccruals;
          }
        >();
        for (const accrual of fundDividendAccruals) {
          if (!Number.isFinite(accrual.amountAnchor) || accrual.amountAnchor <= 0) continue;
          const key = accrual.fundId.toString();
          const entry = accrualsByFund.get(key);
          if (entry) entry.list.push(accrual);
          else accrualsByFund.set(key, { fundId: accrual.fundId, list: [accrual] });
        }
        await Promise.all(
          [...accrualsByFund.values()].map(async ({ fundId, list }) => {
            // Read the fund + its unit-holder positions ONCE per fund, then reuse
            // across all of this fund's accruals, they're constant during
            // dividend processing (see processIndexFundDividend's prefetch doc).
            let prefetch: FundDividendPrefetch | undefined;
            try {
              const fund = await getFundById(db, fundId);
              if (fund) prefetch = { fund, positions: await listFundPositions(db, fundId) };
            } catch {
              prefetch = undefined; // fall back to per-call fetch on any read hiccup
            }
            for (const [index, accrual] of list.entries()) {
              await processIndexFundDividend(
                db,
                accrual.fundId,
                accrual.amountAnchor,
                accrual.corporationId,
                accrual.shares,
                {
                  turn: settledTurn,
                  prefetch,
                  payoutKey: String(index),
                }
              );
            }
          })
        );
      }
    }
  });
}
