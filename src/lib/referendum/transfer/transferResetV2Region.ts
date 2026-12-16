import type { Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countriesCoreTables";
import type { ResetRegionalOpeningBoard } from "@/lib/resetFinance/rules/regionalOpeningBoard";
import type { ResetLawOpeningBoard } from "@/lib/resetLegislation/rules/openingBoard";
import type { ResetMetricSnapshot } from "@/lib/resetMetrics/rules/snapshot";
import { inheritedCalibrationRegion } from "@/lib/resetMetrics/rules/conversionCalibration";
import { RESET_V2_READY } from "@/lib/resetVersions/availability";
import { isResetV2Country, resetSystemVersionsForCountry } from "@/lib/resetVersions/rules";
import {
  transferResetV2Fiscal,
  transferResetV2FiscalToIreland,
  transferResetV2Law,
  transferResetV2LawToIreland,
  transferResetV2Metric,
  transferResetV2MetricToIreland,
} from "./rules/resetV2Transfer";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { politicalMetricsCollection } from "@/lib/db/repositories/politicalMetrics";
import { resetMetricSnapshotsCollection } from "@/lib/db/repositories/resetMetricSnapshots";
import { resetLawOpeningBoardsCollection } from "@/lib/db/repositories/resetLawOpeningBoards";
import { resetRegionalOpeningBoardsCollection } from "@/lib/db/repositories/resetRegionalOpeningBoards";
import { POLITICAL_METRIC_FAMILIES } from "@/lib/politicalMetrics/families";
import type { PoliticalMetricId } from "@/lib/politicalMetrics/types";
import { ownedPoliticalValues } from "@/lib/resetMetrics/rules/ownedInputs";

const VERSION_PROJECTION = {
  preset: 1,
  currentTurn: 1,
  currentYear: 1,
  resetWorldId: 1,
  metricsSystemVersion: 1,
  legislationSystemVersion: 1,
  cabinetSystemVersion: 1,
  demographicsSystemVersion: 1,
  resetVersionSeeds: 1,
} as const;

async function retainCohortCalibration(board: ResetMetricSnapshot, regionId: string) {
  if (board.modeledOpening) return board;
  const source = inheritedCalibrationRegion(board.countryId, regionId);
  const {
    openingLifeCalibration1991,
    openingFertilityPolicyInputs1991,
    openingMigrationPolicyInputs1991,
  } = await import("@/lib/resetMetrics/openingSeed1991");
  const cohortLife: Readonly<
    Record<string, Record<string, { openingYears: number; modeledYears: number }>>
  > = openingLifeCalibration1991();
  const fertility: Readonly<Record<string, Record<string, number>>> =
    openingFertilityPolicyInputs1991();
  const migration: Readonly<Record<string, Record<string, number>>> =
    openingMigrationPolicyInputs1991();
  const life = cohortLife[source.countryId]?.[source.regionId];
  const birthRateIndex = fertility[source.countryId]?.[source.regionId];
  const migrationRate = migration[source.countryId]?.[source.regionId];
  if (!life || birthRateIndex === undefined || migrationRate === undefined) {
    throw new Error(`Missing cohort calibration for ${board._id}`);
  }
  return {
    ...board,
    modeledOpening: { preset: "1991-default", year: 1991, life, birthRateIndex, migrationRate },
  };
}

/** Materialize the last owned observations for the receiving country's legacy engine. */
async function retainLegacyPoliticalValues(
  db: Db,
  metric: ResetMetricSnapshot,
  regionId: string,
  toCountryId: CountryId,
  year: number
) {
  const boards = politicalMetricsCollection(db);
  const current = await boards.findOne({ _id: regionId });
  const template =
    current ?? (await boards.findOne({ countryId: toCountryId }, { sort: { _id: 1 } }));
  const baseline =
    template?.values ??
    (Object.fromEntries(POLITICAL_METRIC_FAMILIES.map(({ id }) => [id, 50])) as Record<
      PoliticalMetricId,
      number
    >);
  await boards.updateOne(
    { _id: regionId },
    {
      $set: {
        countryId: metric.countryId,
        values: ownedPoliticalValues(baseline, metric.observations, metric.countryId, year),
      },
    },
    { upsert: true }
  );
}

/** Move the active regional books in the same transaction as the treaty. */
export async function transferCededResetV2Region(
  db: Db,
  regionId: string,
  fromCountryId: CountryId,
  toCountryId: CountryId,
  scale: number
): Promise<void> {
  const gameState = await gameStateCollection(db).findOne(
    { _id: "current" },
    { projection: VERSION_PROJECTION }
  );
  if (!gameState?.resetWorldId) return;
  const source = resetSystemVersionsForCountry(gameState, RESET_V2_READY, fromCountryId);
  const target = resetSystemVersionsForCountry(gameState, RESET_V2_READY, toCountryId);
  const moveMetrics = target.metrics === "v2";
  const moveLegislation = target.legislation === "v2";
  if (!moveMetrics && source.metrics !== "v2" && !moveLegislation && source.legislation !== "v2")
    return;

  const worldId = gameState.resetWorldId;
  const sourceKey = { _id: `${fromCountryId}:${regionId}`, worldId };
  const targetKey = { _id: `${toCountryId}:${regionId}` };
  const metrics = resetMetricSnapshotsCollection<ResetMetricSnapshot>(db);
  const laws = resetLawOpeningBoardsCollection<ResetLawOpeningBoard>(db);
  const finance = resetRegionalOpeningBoardsCollection<ResetRegionalOpeningBoard>(db);

  // MongoDB does not support parallel commands in a transaction. Complete the
  // source reads before replacing or dropping any of these live records.
  const sourceMetric = source.metrics === "v2" ? await metrics.findOne(sourceKey) : null;
  const sourceLaw = source.legislation === "v2" ? await laws.findOne(sourceKey) : null;
  const sourceFiscal = source.legislation === "v2" ? await finance.findOne(sourceKey) : null;
  if (moveMetrics && source.metrics === "v2" && !sourceMetric) {
    throw new Error(`Missing transferable metric board for ${sourceKey._id}`);
  }
  if (moveLegislation && source.legislation === "v2" && (!sourceLaw || !sourceFiscal)) {
    throw new Error(`Missing transferable law or fiscal board for ${sourceKey._id}`);
  }
  if (isResetV2Country(toCountryId)) {
    let metric = sourceMetric;
    let law = sourceLaw;
    let fiscal = sourceFiscal;
    if ((moveMetrics && !metric) || (moveLegislation && !law)) {
      const { legacyCessionMetric, legacyCessionLawAndFinance } =
        await import("./legacyCessionOpening");
      const legacy = {
        regionId,
        fromCountryId,
        toCountryId,
        worldId,
        currentTurn: gameState.currentTurn,
        currentYear: gameState.currentYear,
        preset: gameState.preset ?? "1991-default",
        scale,
      };
      if (moveMetrics && !metric) metric = await legacyCessionMetric(db, legacy);
      if (moveLegislation && !law) ({ law, fiscal } = await legacyCessionLawAndFinance(db, legacy));
    }
    if (moveMetrics && metric) {
      const calibrated =
        target.demographics === "v2" ? await retainCohortCalibration(metric, regionId) : metric;
      const moved = transferResetV2Metric(calibrated, toCountryId, regionId, scale);
      for (const observation of Object.values(moved.observations)) {
        if (!observation.countryBasis || observation.countryBasis.countryId === toCountryId)
          continue;
        observation.status = "proxy";
        observation.note +=
          " Inherited from the prior government pending the receiving country's measurement.";
        delete observation.countryBasis;
        delete observation.definitionVersion;
      }
      await metrics.replaceOne(targetKey, moved, { upsert: true });
    }
    if (moveLegislation && law && fiscal) {
      await laws.replaceOne(targetKey, transferResetV2Law(law, toCountryId, regionId, scale), {
        upsert: true,
      });
      await finance.replaceOne(
        targetKey,
        transferResetV2Fiscal(fiscal, toCountryId, regionId, scale),
        {
          upsert: true,
        }
      );
    }
  }
  if (sourceMetric && !moveMetrics) {
    await retainLegacyPoliticalValues(
      db,
      sourceMetric,
      regionId,
      toCountryId,
      gameState.currentYear
    );
  }
  if (sourceMetric) await metrics.deleteOne(sourceKey);
  if (sourceLaw) await laws.deleteOne(sourceKey);
  if (sourceFiscal) await finance.deleteOne(sourceKey);
}

/** Move Northern Ireland's world-bound v2 regional boards into Ireland. */
export async function transferResetV2RegionToIreland(
  db: Db,
  regionId: string,
  scale = 1
): Promise<void> {
  if (regionId !== "NIR") return;
  const gameState = await gameStateCollection(db).findOne(
    { _id: "current" },
    {
      projection: VERSION_PROJECTION,
    }
  );
  if (!gameState?.resetWorldId) return;
  const ukVersions = resetSystemVersionsForCountry(gameState, RESET_V2_READY, "UK");
  const ieVersions = resetSystemVersionsForCountry(gameState, RESET_V2_READY, "IE");
  const metricsReady = ukVersions.metrics === "v2" && ieVersions.metrics === "v2";
  if (!metricsReady && !(ukVersions.legislation === "v2" && ieVersions.legislation === "v2"))
    return;

  const worldId = gameState.resetWorldId;
  const sourceId = `UK:${regionId}`;
  const targetId = `IE:${regionId}`;
  const metrics = resetMetricSnapshotsCollection<ResetMetricSnapshot>(db);
  const laws = resetLawOpeningBoardsCollection<ResetLawOpeningBoard>(db);
  const regionalFinance = resetRegionalOpeningBoardsCollection<ResetRegionalOpeningBoard>(db);
  const legislationReady = ukVersions.legislation === "v2" && ieVersions.legislation === "v2";
  const [sourceMetric, sourceLaw, sourceFiscal, targetMetric, targetLaw, targetFiscal] =
    await Promise.all([
      metricsReady ? metrics.findOne({ _id: sourceId, worldId }) : Promise.resolve(null),
      legislationReady ? laws.findOne({ _id: sourceId, worldId }) : Promise.resolve(null),
      legislationReady
        ? regionalFinance.findOne({ _id: sourceId, worldId })
        : Promise.resolve(null),
      metricsReady ? metrics.findOne({ _id: targetId, worldId }) : Promise.resolve(null),
      legislationReady ? laws.findOne({ _id: targetId, worldId }) : Promise.resolve(null),
      legislationReady
        ? regionalFinance.findOne({ _id: targetId, worldId })
        : Promise.resolve(null),
    ]);
  const metricInput = sourceMetric ?? targetMetric;
  const lawInput = sourceLaw ?? targetLaw;
  const fiscalInput = sourceFiscal ?? targetFiscal;
  if (metricsReady && !metricInput)
    throw new Error(`${regionId} v2 metric board is missing before reunification`);
  if (legislationReady && (!lawInput || !fiscalInput)) {
    throw new Error(`${regionId} v2 law or fiscal board is missing before reunification`);
  }

  if (metricsReady && metricInput)
    await metrics.replaceOne(
      { _id: targetId },
      transferResetV2MetricToIreland(metricInput, regionId, sourceMetric ? scale : 1),
      { upsert: true }
    );

  if (legislationReady && lawInput && fiscalInput) {
    await Promise.all([
      laws.replaceOne(
        { _id: targetId },
        transferResetV2LawToIreland(lawInput, regionId, sourceLaw ? scale : 1),
        {
          upsert: true,
        }
      ),
      regionalFinance.replaceOne(
        { _id: targetId },
        transferResetV2FiscalToIreland(fiscalInput, regionId, sourceFiscal ? scale : 1),
        { upsert: true }
      ),
    ]);
  }

  // Delete sources only after every applicable replacement exists. A retry can
  // use either side, so an interruption between these idempotent deletes is safe.
  await Promise.all([
    metrics.deleteOne({ _id: sourceId, worldId }),
    ...(legislationReady
      ? [
          laws.deleteOne({ _id: sourceId, worldId }),
          regionalFinance.deleteOne({ _id: sourceId, worldId }),
        ]
      : []),
  ]);
}
