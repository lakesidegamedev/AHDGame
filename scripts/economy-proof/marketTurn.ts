/** One turn's market, saved whole: everything the solver was handed, and what it answered. */
import { readFileSync, writeFileSync } from "node:fs";
import { deserialize, serialize } from "node:v8";
import { gunzipSync, gzipSync } from "node:zlib";
import type { advanceProducerEconomy } from "@/lib/market/producerMarket/production";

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
  /** What the engine made and delivered, kept so a limit can be checked against it. */
  outcome: Pick<MarketResult, "producers" | "orderOutcomes" | "accounts">;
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

export function writeMarketTurn(
  file: string,
  whole: MarketInput,
  sectors: readonly PlantLabel[],
  result: MarketResult
): MarketTurn {
  const { countryOfProducer, ...input } = whole;
  const ids = input.producers.map((plan) => plan.id);
  const turn: MarketTurn = {
    input,
    countries: countryOfProducer
      ? Object.fromEntries(ids.map((id) => [id, countryOfProducer(id) ?? ""]))
      : null,
    plants: labelPlants(ids, sectors),
    outcome: {
      producers: result.producers,
      orderOutcomes: result.orderOutcomes.map((row) => ({ ...row })),
      accounts: result.accounts,
    },
  };
  writeFileSync(file, gzipSync(serialize(turn), { level: 3 }));
  return turn;
}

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
