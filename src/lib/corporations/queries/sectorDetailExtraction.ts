/**
 * Extraction-only resource capacity context for the sector detail query.
 * Extracted verbatim from sectorDetail.ts (pure code motion; no behavior
 * change).
 */
import type { Db } from "mongodb";
import type { CorporateSector } from "@/lib/db/types/corporation";
import type { StateResourceCapacity } from "@/lib/db/types/stateResourceCapacity";
import type { ExtractionContract } from "@/lib/db/types/extractionContract";
import { activeExtractionContractFilter } from "@/lib/db/collections/extractionContracts";
import {
  computeExtractionCapacityMultipliers,
  type ExtractionSectorInput,
} from "@/lib/turn/extraction/extractionCapacity";
import { SECTOR_STRATEGIES } from "@/lib/constants/sectorStrategies";
import {
  getSectorHostFxRate,
  resolveSectorHostCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { getSeedCurrencyCode } from "@/lib/constants/currencies";
import type { CountryId } from "@/lib/constants/countries";
import { readCorpEconomicAnchor } from "@/lib/currency/corpEconomyFields";
import { EXTRACTABLE_RESOURCES } from "@/lib/constants/commodities";
import { extractionDesiredUnits } from "@/lib/extraction/capacityHaircut";
import { loadWorldEraUnitScale, loadWorldPreset } from "@/lib/currency/gdpAnchorRate";
import { getExtractionOutputScaleEnabled } from "@/lib/market/featureFlag";
import {
  extractionRebalanceShare,
  scaleCapacityDocForRebalance,
} from "@/lib/extraction/rules/extractionRebalance";
import { extractionCapacityRebased } from "@/lib/extraction/rules/extractionCapacityRebase";
import {
  buildSlidingDepositContextForState,
  getSeededStateResources,
  loadSharedSlidingDepositRuntimeInputs,
} from "@/lib/extraction/slidingDepositContext";
import type { GameConfig } from "@/lib/db/types/gameConfig";
import type { ExtractableResource } from "@/lib/constants/commodities";
import type { OperatingSectorType } from "@/lib/constants/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { stateResourceCapacityCollection } from "@/lib/db/repositories/stateResourceCapacity";
import { extractionContractsCollection } from "@/lib/db/repositories/extractionContracts";

export type PreloadedExtractionConfig = Pick<
  GameConfig,
  | "extractionOutputScaleEnabled"
  | "producerExtractionRebalanceStage"
  | "producerExtractionRebalanceStartTurn"
  | "producerExtractionCapacityRebasedTurn"
>;

export async function computeSectorExtractionCapacityContext(
  db: Db,
  sector: CorporateSector,
  sectorType: OperatingSectorType,
  currentTurn?: number,
  preloadedGameConfig?: PreloadedExtractionConfig | null
) {
  // ── Extraction-only: resource capacity and per-resource multipliers ──
  // Must be computed before supply flows so stateResources is available
  // for capacity filtering and thisSectorMultipliers for the supplies map.
  // Same unit basis as the turn clamp (era-scaled prices + per-resource output
  // scale); without this the page reports ~1.0 multipliers while the engine
  // rations the same sector 70-174x harder on era worlds.
  const [eraUnitScale, gameConfigDoc] = await Promise.all([
    loadWorldEraUnitScale(db),
    preloadedGameConfig !== undefined
      ? Promise.resolve(preloadedGameConfig)
      : gameConfigCollection(db).findOne(
          { _id: "default" },
          {
            projection: {
              extractionOutputScaleEnabled: 1,
              producerExtractionRebalanceStage: 1,
              producerExtractionRebalanceStartTurn: 1,
              producerExtractionCapacityRebasedTurn: 1,
            },
          }
        ),
  ]);
  const extractionOutputScaleEnabled = await getExtractionOutputScaleEnabled(gameConfigDoc);
  const rebalanceShare =
    typeof currentTurn === "number" && Number.isFinite(currentTurn)
      ? extractionRebalanceShare(
          gameConfigDoc?.producerExtractionRebalanceStage,
          gameConfigDoc?.producerExtractionRebalanceStartTurn,
          currentTurn
        )
      : extractionRebalanceShare(
          gameConfigDoc?.producerExtractionRebalanceStage,
          gameConfigDoc?.producerExtractionRebalanceStartTurn,
          0
        );
  let stateResources: Partial<Record<ExtractableResource, number>> | null | undefined = undefined;
  let storedStateResources: Partial<Record<ExtractableResource, number>> | null | undefined =
    undefined;
  const seededStateResources: Partial<Record<ExtractableResource, number>> = {};
  let countryEconScale = 0;
  let marketHeatByResource: Partial<Record<ExtractableResource, number>> = {};
  let thisSectorMultipliers: Partial<Record<ExtractableResource, number>> = {};
  // Strategy-picker preview (turn-899 misallocation finding): per candidate
  // strategy, THIS sector's capacity multipliers if it retooled — so the
  // projected ₳/turn reflects that a huge oil rate is worthless in a state
  // with a trivial oil deposit. null = no cap doc (uncapped legacy state).
  let strategyCapacityMultipliers: Map<
    string,
    Partial<Record<ExtractableResource, number>>
  > | null = null;
  // Total desired (unconstrained) output per resource across ALL extraction
  // sectors in this state — feeds the deposit cap/desired/headroom view.
  const extractionDesiredByResource: Partial<Record<ExtractableResource, number>> = {};

  if (sectorType === "extraction") {
    const [capDoc, preset] = await Promise.all([
      stateResourceCapacityCollection(db).findOne(
        { stateId: sector.stateId },
        { projection: { stateId: 1, countryId: 1, resources: 1 } }
      ),
      loadWorldPreset(db).catch(() => ""),
    ]);
    const slidingRuntime =
      rebalanceShare > 0
        ? await loadSharedSlidingDepositRuntimeInputs(db, preset, currentTurn).catch(() => null)
        : null;
    const resolvedCountryId = capDoc?.countryId ?? sector.countryId ?? "";
    countryEconScale = resolvedCountryId
      ? (slidingRuntime?.econScaleByCountry.get(resolvedCountryId) ?? 0)
      : 0;
    marketHeatByResource = slidingRuntime?.marketHeatByResource ?? {};
    const effectiveCapDoc = capDoc
      ? scaleCapacityDocForRebalance(
          capDoc,
          rebalanceShare,
          buildSlidingDepositContextForState({
            countryId: resolvedCountryId,
            stateId: sector.stateId,
            preset,
            econScaleByCountry: slidingRuntime?.econScaleByCountry,
            marketHeatByResource: slidingRuntime?.marketHeatByResource,
          })
        )
      : null;

    // undefined = no cap doc at all (uncapped); null = cap doc exists but has no
    // resources field; Partial<Record> = cap doc with resource data.
    storedStateResources = capDoc ? (capDoc.resources ?? null) : undefined;
    stateResources = effectiveCapDoc ? (effectiveCapDoc.resources ?? null) : undefined;
    if (capDoc) {
      const seeded = getSeededStateResources(resolvedCountryId, sector.stateId, preset);
      for (const resource of EXTRACTABLE_RESOURCES) {
        const val = seeded?.[resource] ?? 0;
        if (val > 0) seededStateResources[resource] = val;
      }
    }

    if (effectiveCapDoc) {
      const hostCorp = {
        countryId: resolvedCountryId,
        liquidCurrencyCode: getSeedCurrencyCode(resolvedCountryId as CountryId, preset),
      };
      const [extractionContracts, allStateSectors, hostRate] = await Promise.all([
        extractionContractsCollection(db)
          .find({ stateId: sector.stateId, ...activeExtractionContractFilter() })
          .toArray(),
        corporateSectorsCollection(db)
          .find({ stateId: sector.stateId, sectorType: "extraction" })
          .project({
            _id: 1,
            corporationId: 1,
            stateId: 1,
            revenue: 1,
            strategyId: 1,
            extractionRebalanceBasisAppliedTurn: 1,
          })
          .toArray(),
        getSectorHostFxRate(db, sector, hostCorp),
      ]);

      // Sectors share the host state's currency; revenue is stored in that
      // currency. Normalize to the anchor unit (used by COMMODITY_BASE_PRICES
      // and the capacity allocator) at the host rate before per-resource output math.
      const hostCode = resolveSectorHostCurrencyCode(sector, hostCorp);
      const revenueAnchorOf = (rev: number): number =>
        readCorpEconomicAnchor(rev, hostCode, hostRate);

      const sectorInputs: ExtractionSectorInput[] = (
        allStateSectors as Pick<
          CorporateSector,
          | "_id"
          | "corporationId"
          | "stateId"
          | "revenue"
          | "strategyId"
          | "extractionRebalanceBasisAppliedTurn"
        >[]
      ).map((s) => {
        const strat =
          SECTOR_STRATEGIES["extraction"]?.find((st) => st.id === (s.strategyId ?? "standard")) ??
          SECTOR_STRATEGIES["extraction"]?.[0];
        const supplyRates = (strat?.supply ?? {}) as Partial<Record<string, number>>;
        const revenueBasedOutput: Partial<Record<ExtractableResource, number>> = {};
        const sectorRebased = extractionCapacityRebased(gameConfigDoc, s);
        for (const resource of EXTRACTABLE_RESOURCES) {
          const rate = supplyRates[resource] ?? 0;
          if (rate > 0) {
            revenueBasedOutput[resource] = extractionDesiredUnits(
              revenueAnchorOf(s.revenue),
              rate,
              resource,
              eraUnitScale,
              extractionOutputScaleEnabled,
              rebalanceShare,
              sectorRebased
            );
          }
        }
        return {
          sectorId: s._id.toString(),
          stateId: s.stateId,
          corporationId: s.corporationId,
          revenueBasedOutput,
        };
      });

      const multiplierMap = computeExtractionCapacityMultipliers(
        sectorInputs,
        extractionContracts,
        [effectiveCapDoc]
      );
      thisSectorMultipliers = multiplierMap.get(sector._id.toString()) ?? {};

      // Aggregate state-wide desired output per resource (cap vs. demand).
      for (const input of sectorInputs) {
        for (const [resource, output] of Object.entries(input.revenueBasedOutput)) {
          const key = resource as ExtractableResource;
          extractionDesiredByResource[key] =
            (extractionDesiredByResource[key] ?? 0) + (output ?? 0);
        }
      }

      // Per-candidate-strategy multipliers: swap THIS sector's output for
      // what it would produce under each strategy, re-run the shared
      // allocator, and keep the focal sector's multipliers. Contracts and
      // competitor outputs are held fixed — a read-only what-if.
      if (stateResources) {
        strategyCapacityMultipliers = new Map();
        const focalId = sector._id.toString();
        for (const strat of SECTOR_STRATEGIES["extraction"] ?? []) {
          const supplyRates = (strat.supply ?? {}) as Partial<Record<string, number>>;
          const candidateOutput: Partial<Record<ExtractableResource, number>> = {};
          for (const resource of EXTRACTABLE_RESOURCES) {
            const rate = supplyRates[resource] ?? 0;
            if (rate > 0) {
              candidateOutput[resource] = extractionDesiredUnits(
                revenueAnchorOf(sector.revenue),
                rate,
                resource,
                eraUnitScale,
                extractionOutputScaleEnabled,
                rebalanceShare,
                extractionCapacityRebased(gameConfigDoc, sector)
              );
            }
          }
          const candidateInputs = sectorInputs.map((input) =>
            input.sectorId === focalId ? { ...input, revenueBasedOutput: candidateOutput } : input
          );
          const candidateMap = computeExtractionCapacityMultipliers(
            candidateInputs,
            extractionContracts,
            [effectiveCapDoc]
          );
          strategyCapacityMultipliers.set(strat.id, candidateMap.get(focalId) ?? {});
        }
      }
    }
  }
  return {
    stateResources,
    storedStateResources,
    seededStateResources,
    extractionRebalanceShare: rebalanceShare,
    countryEconScale,
    marketHeatByResource,
    thisSectorMultipliers,
    strategyCapacityMultipliers,
    extractionDesiredByResource,
  };
}
