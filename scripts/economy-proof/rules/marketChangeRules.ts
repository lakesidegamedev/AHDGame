/** What-if changes to a saved market turn, for ideas that have no code yet. */
import { z } from "zod";

const factor = z.number().positive().max(1000);

export const marketChangeSchema = z
  .object({
    /** Plant capacity by sector ("extraction") or recipe ("extraction/coal_mining"). */
    capacity: z.record(z.string(), factor).optional(),
    /** Input units per unit of output, by good. */
    inputUse: z.record(z.string(), factor).optional(),
    /** Units and budget of government, investment and other outside orders, by good. */
    outsideOrders: z.record(z.string(), factor).optional(),
    /** Cash in every household wallet. */
    householdCash: factor.optional(),
    /** Solver settings, by the solver's own names. */
    settings: z
      .object({
        spilloverShare: z.number().min(0).max(1),
        storeMarkup: z.number().min(0).max(5),
        ownSitesFirst: z.boolean(),
        stockCoverTurns: z.number().min(0).max(100),
        salesAdvanceAtClearing: z.boolean(),
        salesAdvanceRevenueShare: z.number().min(0).max(1),
        restartProbes: z.boolean(),
        resilientProfitability: z.boolean(),
        askBuyerTieBreak: z.boolean(),
        askCompetitorsMatch: z.boolean(),
        captiveShortValue: z.boolean(),
        captiveMarketValue: z.boolean(),
      })
      .partial()
      .strict()
      .optional(),
  })
  .strict();

export type MarketChange = z.infer<typeof marketChangeSchema>;

interface Plan {
  id: string;
  capacityUnits: number;
  labourCost: number;
  otherOperatingCost: number;
  idleOperatingCost?: number;
  reserveEligibleUpkeep?: number;
  inputs: readonly { commodity: string; unitsPerOutput: number }[];
}
interface Order {
  commodity: string;
  units: number;
  maximumSpend?: number;
}
interface Input {
  producers: readonly Plan[];
  accounts: readonly { id: string; cash: number }[];
  externalOrders?: readonly Order[];
  households?: readonly { accountId: string }[];
}

/** Bigger plants need proportionally more staff and upkeep, so their bills scale with them. */
function resize<P extends Plan>(plan: P, by: number): P {
  const scaled = { ...plan, capacityUnits: plan.capacityUnits * by };
  scaled.labourCost *= by;
  scaled.otherOperatingCost *= by;
  if (scaled.idleOperatingCost !== undefined) scaled.idleOperatingCost *= by;
  if (scaled.reserveEligibleUpkeep !== undefined) scaled.reserveEligibleUpkeep *= by;
  return scaled;
}

export function changeMarket<I extends Input>(
  input: I,
  plants: Readonly<Record<string, { sectorType: string; strategyId: string }>>,
  change: MarketChange
): I {
  const used = new Set<string>();
  const capacityOf = (id: string) => {
    const label = plants[id];
    if (!label || !change.capacity) return 1;
    const recipe = `${label.sectorType}/${label.strategyId}`;
    const key = change.capacity[recipe] !== undefined ? recipe : label.sectorType;
    if (change.capacity[key] === undefined) return 1;
    used.add(key);
    return change.capacity[key];
  };
  const producers = input.producers.map((plan) => {
    const by = capacityOf(plan.id);
    const sized = by === 1 ? plan : resize(plan, by);
    if (!change.inputUse) return sized;
    return {
      ...sized,
      inputs: sized.inputs.map((row) => ({
        ...row,
        unitsPerOutput: row.unitsPerOutput * (change.inputUse![row.commodity] ?? 1),
      })),
    };
  });
  // A misspelt name must not read as "this change does nothing".
  const unknown = Object.keys(change.capacity ?? {}).filter((key) => !used.has(key));
  if (unknown.length > 0) throw new Error(`No plants in this world match ${unknown.join(", ")}`);
  const households = new Set((input.households ?? []).map((row) => row.accountId));
  return {
    ...input,
    ...change.settings,
    producers,
    ...(change.householdCash !== undefined
      ? {
          accounts: input.accounts.map((account) =>
            households.has(account.id)
              ? { ...account, cash: account.cash * change.householdCash! }
              : account
          ),
        }
      : {}),
    ...(change.outsideOrders && input.externalOrders
      ? {
          externalOrders: input.externalOrders.map((order) => {
            const by = change.outsideOrders![order.commodity] ?? 1;
            return {
              ...order,
              units: order.units * by,
              ...(order.maximumSpend !== undefined
                ? { maximumSpend: order.maximumSpend * by }
                : {}),
            };
          }),
        }
      : {}),
  };
}
