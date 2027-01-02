import {
  POLITICAL_OPENING_1991_VERSION,
  RESET_RUNTIME_FIELDS,
} from "@/lib/politicalMetrics/rules/repair1991";
import type { AnyBulkWriteOperation, Db } from "mongodb";
import { logWarning } from "@/lib/utils/errorLog";
import type { State } from "@/lib/db/types/state";
import type { PoliticalMetricsDoc } from "@/lib/db/types/politicalMetrics";
import {
  POLITICAL_METRIC_COUNTRY_IDS,
  type PoliticalMetricId,
  type PoliticalMetricsCountryId,
} from "@/lib/politicalMetrics/types";
import {
  POLITICAL_BASELINE_ANCHORS,
  baselineFor,
} from "@/lib/politicalMetrics/seeds/baselineAnchors";
import { REGIONAL_MODIFIERS_1953 } from "@/lib/politicalMetrics/seeds/regionalModifiers1953";
import { getRegionalTexture1991 } from "@/lib/politicalMetrics/seeds/regionalTexture1991";
import { getRegionalTexture1953 } from "@/lib/politicalMetrics/seeds/regionalTexture1953";
import {
  getModeledOpening1979,
  getNonPlayableBoards,
} from "@/lib/politicalMetrics/seeds/nonPlayableBoards";
import { ALL_BOARD_COUNTRY_IDS } from "@/lib/politicalMetrics/seeds/nonPlayableBoardsSchema";
import { statesCollection } from "@/lib/db/repositories/states";
import { rpRegionsForCountry } from "@/lib/world/rp/rpModeManifest";
import { politicalMetricsCollection } from "@/lib/db/repositories/politicalMetrics";
import type { Document } from "mongodb";

/**
 * The 1953 preset carrying both authored modifiers and generated texture.
 * Applying either 1953 regional input to another era's baselines would dress
 * it in the wrong year's regional character.
 */
const TEXTURE_PRESET = "1953-default";

const PLAYABLE = new Set<string>(POLITICAL_METRIC_COUNTRY_IDS);
/**
 * Non-playable countries seed from the committed, derived board file instead of
 * the anchor table. A country in NEITHER set is skipped entirely rather than
 * given a neutral board; a 63-family doc of 50s would look authored while
 * meaning nothing, which is the failure mode this whole project exists to end.
 */
const BOARD_COUNTRIES = new Set<string>(ALL_BOARD_COUNTRY_IDS);
// PoliticalMetricsCountryId is a subset of CountryId, so the Mongo filter needs
// the wider element type to satisfy the State schema.
const SEEDED_FILTER: State["countryId"][] = [
  ...POLITICAL_METRIC_COUNTRY_IDS,
  ...([...BOARD_COUNTRIES] as State["countryId"][]),
];
const clampScore = (v: number) => Math.max(0, Math.min(100, v));

/**
 * For an RP macro-region, average its member regions' boards by population.
 * The consolidated map has one ID per macro-region (e.g. IN_ALL), while the
 * committed boards are keyed by full-resolution source region; without this
 * aggregation a Realpolitik world would seed political metrics only for the
 * playable anchor countries.
 */
function aggregateRpRegionBoard(
  countryId: string,
  stateId: string,
  countryBoards: Record<string, Record<PoliticalMetricId, number>>,
  populations: Readonly<Record<string, number>> | undefined
): Record<PoliticalMetricId, number> | undefined {
  const def = rpRegionsForCountry(countryId).find((entry) => entry.id === stateId);
  if (!def) return undefined;
  const sourceIds =
    def.members === "*"
      ? Object.keys(countryBoards)
      : def.members.filter((id) => countryBoards[id] !== undefined);
  if (sourceIds.length === 0) return undefined;
  const weights = sourceIds.map((id) => {
    const pop = populations?.[id];
    return typeof pop === "number" && Number.isFinite(pop) && pop > 0 ? pop : 1;
  });
  const metricIds = new Set<PoliticalMetricId>();
  for (const id of sourceIds) {
    for (const metricId of Object.keys(countryBoards[id]!) as PoliticalMetricId[]) {
      metricIds.add(metricId);
    }
  }
  const out = {} as Record<PoliticalMetricId, number>;
  for (const metricId of metricIds) {
    let total = 0;
    let totalWeight = 0;
    for (let i = 0; i < sourceIds.length; i++) {
      const value = countryBoards[sourceIds[i]!]?.[metricId];
      if (typeof value !== "number" || !Number.isFinite(value)) continue;
      total += value * weights[i]!;
      totalWeight += weights[i]!;
    }
    if (totalWeight > 0) out[metricId] = Math.round((total / totalWeight) * 10) / 10;
  }
  return out;
}

/**
 * Seeds one politicalMetrics doc per US/UK/RU/DD region present in `states`:
 * value = clamp(baseline at `year` + regional character, 0, 100), where the
 * character is the sparse hand-authored modifier where one exists, else the
 * generated texture deviation.
 *
 * Baselines resolve by in-game YEAR through the anchor table, never by seed
 * preset, so authored era anchors give later presets their own national
 * values. Texture resolves by seed PRESET, never by year: 1953 prefers
 * explicit modifiers, 1991 uses its population-centered texture.
 */
export async function seedPoliticalMetrics(
  db: Db,
  reset: boolean,
  log: (msg: string) => void,
  year: number,
  preset: string
): Promise<{ regionsSeeded: number }> {
  // Non-playable boards are keyed by preset: each era overlays its own authored
  // metric values and is scored against that era's band. A world whose preset
  // has no emitted board seeds NO non-playable boards rather than falling back
  // to another era's; a 2019 world wearing 1953 numbers is exactly the silent
  // wrongness this project exists to end.
  let modeledPopulations: Record<string, Record<string, number>> | undefined;
  let boardsForPreset =
    preset === "2027-default"
      ? await import("@/lib/politicalMetrics/seeds/modeledOpening2027.json").then((module) => {
          const modeled = module.default as {
            boards: Record<string, Record<string, Record<PoliticalMetricId, number>>>;
            populations: Record<string, Record<string, number>>;
          };
          modeledPopulations = modeled.populations;
          return modeled.boards;
        })
      : getNonPlayableBoards()[preset];
  if (preset === "1979-default" && boardsForPreset) {
    const modeled = getModeledOpening1979();
    boardsForPreset = { ...boardsForPreset, ...modeled.boards };
    modeledPopulations = modeled.populations;
  }
  if (!boardsForPreset) {
    log(`No non-playable political boards emitted for preset ${preset}; playables only`);
  }
  if (reset) {
    await politicalMetricsCollection<Document>(db)
      .drop()
      .catch((error) => {
        logWarning("Collection drop failed (may not exist)", {
          component: "AdminSeed",
          action: "drop collection",
          metadata: { collection: "politicalMetrics", error: String(error) },
        });
      });
  }

  const states = await statesCollection(db)
    .find({ countryId: { $in: SEEDED_FILTER } })
    .toArray();

  const now = new Date();
  let regionsSeeded = 0;
  const ops: AnyBulkWriteOperation<PoliticalMetricsDoc>[] = [];
  for (const state of states) {
    const isPlayable = PLAYABLE.has(state.countryId);
    if (!isPlayable && !BOARD_COUNTRIES.has(state.countryId)) continue;
    const values = {} as Record<PoliticalMetricId, number>;
    if (isPlayable) {
      // Playables: year-anchored baselines + regional character. The texture
      // applies only on the preset it was derived for; elsewhere the board
      // keeps its previous baseline+modifier shape. A present modifier wins
      // outright over texture (deliberate history is not diluted), which the
      // generator also guarantees by emitting zero there; belt and braces.
      const countryId = state.countryId as PoliticalMetricsCountryId;
      const modifiers =
        preset === TEXTURE_PRESET ? (REGIONAL_MODIFIERS_1953[countryId][state._id] ?? {}) : {};
      const texture =
        preset === "1991-default"
          ? (getRegionalTexture1991()[countryId]?.[state._id] ?? {})
          : preset === TEXTURE_PRESET
            ? (getRegionalTexture1953()[countryId]?.[state._id] ?? {})
            : {};
      for (const metricId of Object.keys(
        POLITICAL_BASELINE_ANCHORS[countryId]
      ) as PoliticalMetricId[]) {
        values[metricId] = clampScore(
          baselineFor(countryId, metricId, year) + (modifiers[metricId] ?? texture[metricId] ?? 0)
        );
      }
    } else {
      // Non-playables: the region's OWN derived board. The legacy seeds carry
      // real per-region variation in the political half, so a national board
      // replicated across regions would flatten regional approval, corp margins,
      // crises and demographics. A region missing from the board is skipped, not
      // given its country's board as a fallback; same rule as an unknown
      // country, for the same reason: a plausible-looking wrong board is exactly
      // the failure mode this project exists to end.
      const countryBoards = boardsForPreset?.[state.countryId];
      const directBoard = countryBoards?.[state._id];
      const regionBoard =
        directBoard ??
        (countryBoards
          ? aggregateRpRegionBoard(
              state.countryId,
              state._id,
              countryBoards,
              modeledPopulations?.[state.countryId]
            )
          : undefined);
      if (!regionBoard) continue;
      for (const [metricId, v] of Object.entries(regionBoard)) {
        values[metricId as PoliticalMetricId] = clampScore(v);
      }
    }
    const countryId = state.countryId as PoliticalMetricsCountryId;
    const doc: PoliticalMetricsDoc = {
      _id: state._id,
      countryId,
      values,
      lastUpdated: now,
      ...(preset === "1991-default"
        ? { politicalOpeningVersion: POLITICAL_OPENING_1991_VERSION }
        : {}),
    };
    ops.push({
      updateOne: {
        filter: { _id: state._id },
        update: {
          $set: doc,
          $unset: {
            ...Object.fromEntries(RESET_RUNTIME_FIELDS.map((field) => [field, ""])),
            residuals: "",
            lawCapacityBasis: "",
            playableTexture1953MigrationId: "",
            ...(preset !== "1991-default" ? { politicalOpeningVersion: "" } : {}),
          },
        },
        upsert: true,
      },
    });
    regionsSeeded++;
  }

  if (ops.length > 0) {
    await politicalMetricsCollection(db).bulkWrite(ops, { ordered: true });
  }
  log(`Seeded political metrics for ${regionsSeeded} regions (playables + board countries)`);
  return { regionsSeeded };
}
