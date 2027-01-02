/** One turn's market, saved whole: everything the solver was handed, and what it answered. */
import { readFileSync, writeFileSync } from "node:fs";
import { deserialize, serialize } from "node:v8";
import { gunzipSync, gzipSync } from "node:zlib";
import type { advanceProducerEconomy } from "@/lib/market/producerMarket/production";
import type { RunStages } from "./rules/runPlanRules";

export type MarketInput = Parameters<typeof advanceProducerEconomy>[0];
export type MarketResult = ReturnType<typeof advanceProducerEconomy>;

export interface PlantLabel {
  id: string;
  sectorType: string;
  strategyId: string;
  countryId: string;
}

export interface MarketTurn {
  /** The solver's input, with its one callback stored as `countries`. */
  input: Omit<MarketInput, "countryOfProducer">;
  countries: Record<string, string> | null;
  plants: Record<string, PlantLabel>;
  /** Switches that decide how hard plants plan to run. */
  stages: RunStages;
  /** What the engine made and delivered, kept so a limit can be checked against it. */
  outcome: Pick<MarketResult, "producers" | "orderOutcomes" | "accounts">;
  /** The markets of the turns after it, when the game went on to play them. */
  later?: MarketTurn[];
}

/** Producer ids carry the sector id, so a plant's kind can be looked up from its plan. */
function labelPlants(ids: readonly string[], sectors: readonly PlantLabel[]) {
  const known = new Map(sectors.map((row) => [row.id, row]));
  const plants: Record<string, PlantLabel> = {};
  for (const id of ids) {
    let label = known.get(id);
    if (!label && id.startsWith("[")) {
      const parts = JSON.parse(id) as unknown[];
      label = parts.map((part) => known.get(String(part))).find((row) => row !== undefined);
    }
    if (label) plants[id] = label;
  }
  return plants;
}

export function marketTurnOf(
  whole: MarketInput,
  sectors: readonly PlantLabel[],
  result: MarketResult,
  stages: RunStages
): MarketTurn {
  const { countryOfProducer, ...input } = whole;
  const ids = input.producers.map((plan) => plan.id);
  return {
    input,
    countries: countryOfProducer
      ? Object.fromEntries(ids.map((id) => [id, countryOfProducer(id) ?? ""]))
      : null,
    plants: labelPlants(ids, sectors),
    stages,
    outcome: {
      producers: result.producers,
      orderOutcomes: result.orderOutcomes.map((row) => ({ ...row })),
      accounts: result.accounts,
    },
  };
}

export const writeMarketTurn = (file: string, turn: MarketTurn) =>
  writeFileSync(file, gzipSync(serialize(turn), { level: 3 }));

export const copyOf = (turn: MarketTurn) => deserialize(serialize(turn)) as MarketTurn;

export const readMarketTurn = (file: string): MarketTurn =>
  deserialize(gunzipSync(readFileSync(file))) as MarketTurn;

/** The solver's input again, with its callback put back. */
export function marketInputOf(turn: MarketTurn): MarketInput {
  const { countries } = turn;
  return {
    ...turn.input,
    ...(countries ? { countryOfProducer: (id: string) => countries[id] || undefined } : {}),
  };
}
