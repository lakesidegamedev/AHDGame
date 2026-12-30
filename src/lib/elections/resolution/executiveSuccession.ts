/**
 * Succession watcher for national executives outside the US.
 *
 * Opens a succession record on the government document when the head of
 * government or state falls vacant, marks it overdue past its fill deadline,
 * clears it once someone holds the office, and promotes a deputy in countries
 * whose rule is a permanent deputy. Special elections and legislature or party
 * votes are spawned by executiveSuccessionFill.
 */

import type { AnyBulkWriteOperation, Db } from "mongodb";
import {
  COUNTRY_CONFIGS,
  getCountryConfig,
  isParliamentarySystem,
} from "@/lib/constants/countries";
import type { CountryConfig, CountryId } from "@/lib/constants/countries";
import { getFullSimulationCountryIds } from "@/lib/country/countryTier";
import { getGameStatePreset } from "@/lib/db/collections/gameState";
import { getGameStateCollection } from "@/lib/db/collections";
import { getCountryHistoryCollection } from "@/lib/db/collections/countryHistory";
import { getElectedOfficialsCollection } from "@/lib/db/collections/electedOfficials";
import { getGovernmentFormationsCollection } from "@/lib/db/collections/governmentFormation";
import type {
  ExecutiveSuccessionState,
  GovernmentFormation,
} from "@/lib/db/types/governmentFormation";
import {
  deputyUnavailableRule,
  getSuccessionRule,
  type SuccessionRule,
  openExecutiveVacancy,
  successionStage,
} from "@/lib/elections/rules/executiveSuccession";
import { postSuccessionNews } from "@/lib/elections/resolution/successionNews";
import { processPresidentialSuccession } from "@/lib/turn/presidentialSuccession";
import { logger } from "@/lib/observability/logger";
import { getCountryState, primeCountryStates } from "@/lib/countryState";

/** Turns after the transition by which the first presidential election must have a result. */
const FIRST_PRESIDENT_FILL_TURNS = 60;

const electsPresident = (system: string) =>
  system === "presidential" || system === "semiPresidential";

interface ReformTransition {
  vacatedTurn: number;
  electionAtTurn: number;
}

/** When a country's constitutional reform created its elected presidency, and when the first election fell due. */
async function findReformTransition(
  db: Db,
  countryId: CountryId
): Promise<ReformTransition | null> {
  const history = await getCountryHistoryCollection(db);
  const event = await history.findOne(
    {
      countryId,
      eventType: "regime_escalation",
      "details.subtype": "constitutional_reform",
      "details.electionAtTurn": { $type: "number" },
    },
    { sort: { turn: -1 }, projection: { turn: 1, "details.electionAtTurn": 1 } }
  );
  const electionAtTurn = (event?.details as { electionAtTurn?: unknown } | undefined)
    ?.electionAtTurn;
  if (!event || typeof event.turn !== "number" || typeof electionAtTurn !== "number") return null;
  return { vacatedTurn: event.turn, electionAtTurn };
}

/**
 * Seat the vacant office an elected presidency needs. A country that became a
 * republic before the reform settled its head of state, or whose office row
 * was lost, has no president and no office for the watcher to see, so no
 * election would ever be called.
 */
async function seatVacantPresidency(db: Db, countryId: CountryId, now: Date): Promise<void> {
  await (
    await getElectedOfficialsCollection(db)
  ).updateOne(
    { countryId, officeType: "president" },
    {
      $setOnInsert: {
        countryId,
        officeType: "president",
        state: countryId,
        characterId: null,
        nppId: null,
        party: null,
        createdAt: now,
        updatedAt: now,
      },
    } as Record<string, unknown>,
    { upsert: true }
  );
}

export interface ExecutiveSuccessionResult {
  opened: number;
  cleared: number;
  overdue: number;
  promoted: number;
}

export async function processExecutiveSuccession(
  db: Db,
  currentTurn: number,
  now: Date
): Promise<ExecutiveSuccessionResult> {
  const result: ExecutiveSuccessionResult = { opened: 0, cleared: 0, overdue: 0, promoted: 0 };
  const gameState = await (
    await getGameStateCollection(db)
  ).findOne({ _id: "current" }, { projection: { preIteration: 1 } });
  // Founding seats every office at once; there is nothing to succeed.
  if (gameState?.preIteration?.active) return result;

  const preset = await getGameStatePreset(db);
  const fullSimCountryIds = await getFullSimulationCountryIds(db);
  await primeCountryStates(db, fullSimCountryIds);
  const rules = new Map<CountryId, { rule: SuccessionRule; config: CountryConfig }>();
  for (const countryId of fullSimCountryIds) {
    try {
      const staticConfig = getCountryConfig(countryId, preset);
      const runtime =
        typeof (db as { collection?: unknown }).collection === "function"
          ? await getCountryState(db, countryId)
          : null;
      const config = runtime
        ? { ...staticConfig, governmentType: runtime.governmentType }
        : staticConfig;
      rules.set(countryId, { rule: getSuccessionRule(countryId, config.governmentType), config });
    } catch (err) {
      logger.error("Turn", `Executive succession has no rule for ${countryId}`, err);
    }
  }
  if (rules.size === 0) return result;

  const govCol = getGovernmentFormationsCollection(db);
  const govs = new Map(
    (await govCol.find({ _id: { $in: [...rules.keys()] } }).toArray()).map((g) => [g._id, g])
  );
  const offices = [
    ...new Set(
      [...rules.values()].flatMap(({ rule }) =>
        rule.actingOffice && rule.fill === "deputy_permanent"
          ? [rule.office, rule.actingOffice]
          : [rule.office]
      )
    ),
  ];
  const officeRows = await (
    await getElectedOfficialsCollection(db)
  )
    .find(
      { officeType: { $in: offices } },
      { projection: { officeType: 1, countryId: 1, characterId: 1, nppId: 1 } }
    )
    .toArray();

  const ops: AnyBulkWriteOperation<GovernmentFormation>[] = [];
  const promotable: CountryId[] = [];
  const news: Array<Parameters<typeof postSuccessionNews>> = [];
  const reformTransitions = new Map<CountryId, ReformTransition | null>();
  for (const [countryId, { rule: baseRule, config }] of rules) {
    const gov = govs.get(countryId);
    if (!gov) continue;
    let vacant: boolean;
    let seatedPresidency = false;
    if (isParliamentarySystem(config)) {
      vacant = gov.status === "pending" && !gov.pmCharacterId && !gov.pmNppId;
    } else {
      const row = officeRows.find(
        (o) => o.officeType === baseRule.office && o.countryId === countryId
      );
      if (!row) {
        if (!electsPresident(config.governmentType)) continue;
        await seatVacantPresidency(db, countryId, now);
        seatedPresidency = true;
        vacant = true;
      } else {
        vacant = row.characterId == null && row.nppId == null;
      }
    }

    if (!vacant) {
      if (gov.succession) {
        ops.push({
          updateOne: { filter: { _id: countryId }, update: { $unset: { succession: "" } } },
        });
        result.cleared++;
      }
      continue;
    }
    // A permanent deputy only helps when one is seated. With the deputy seat
    // empty too (a double vacancy) the office goes to a special election.
    let rule = baseRule;
    if (baseRule.fill === "deputy_permanent" && config.governmentType === "presidential") {
      const deputy = officeRows.find(
        (o) => o.officeType === baseRule.actingOffice && o.countryId === countryId
      );
      if (deputy && (deputy.characterId != null || deputy.nppId != null)) {
        promotable.push(countryId);
      } else {
        rule = deputyUnavailableRule(baseRule);
      }
    }
    const existing = gov.succession;
    if (existing?.fill === "deputy_permanent" && rule.fill === "direct_election") {
      // The deputy left or was barred after the record opened: re-plan from the original vacancy.
      const vacancy = openExecutiveVacancy(rule, existing.vacatedTurn);
      ops.push({
        updateOne: {
          filter: { _id: countryId },
          update: {
            $set: {
              "succession.fill": rule.fill,
              "succession.actingLabel": rule.actingLabel,
              "succession.actingUntilTurn": vacancy.actingUntilTurn,
              "succession.fillByTurn": vacancy.fillByTurn,
              updatedAt: now,
            },
          },
        },
      });
    } else if (!existing) {
      let vacancy = openExecutiveVacancy(rule, currentTurn);
      if (seatedPresidency) {
        // Date the vacancy from the reform that created the presidency so the
        // first election, which the transition promised, is called now rather
        // than after a fresh acting period.
        let transition = reformTransitions.get(countryId);
        if (transition === undefined) {
          transition = await findReformTransition(db, countryId);
          reformTransitions.set(countryId, transition);
        }
        if (transition) {
          vacancy = {
            vacatedTurn: transition.vacatedTurn,
            actingUntilTurn: transition.electionAtTurn,
            fillByTurn: transition.electionAtTurn + FIRST_PRESIDENT_FILL_TURNS,
          };
        }
      }
      const state: ExecutiveSuccessionState = {
        office: rule.office,
        fill: rule.fill,
        actingLabel: rule.actingLabel,
        vacatedTurn: vacancy.vacatedTurn,
        actingUntilTurn: vacancy.actingUntilTurn,
        fillByTurn: vacancy.fillByTurn,
        overdue: false,
      };
      ops.push({
        updateOne: {
          filter: { _id: countryId },
          update: { $set: { succession: state, updatedAt: now } },
        },
      });
      result.opened++;
      news.push([
        countryId,
        { event: "vacancy", office: rule.office, actingLabel: rule.actingLabel },
      ]);
    } else if (!existing.overdue && successionStage(existing, currentTurn) === "overdue") {
      ops.push({
        updateOne: {
          filter: { _id: countryId },
          update: { $set: { "succession.overdue": true, updatedAt: now } },
        },
      });
      logger.warn(
        "Turn",
        `Executive succession overdue in ${countryId}: ${existing.office} vacant since turn ${existing.vacatedTurn}`
      );
      result.overdue++;
      news.push([countryId, { event: "overdue", office: existing.office }]);
    }
  }
  if (ops.length > 0) await govCol.bulkWrite(ops, { ordered: false });
  for (const [countryId, input] of news) await postSuccessionNews(countryId, input);

  const promoted: CountryId[] = [];
  const barred: CountryId[] = [];
  for (const countryId of promotable) {
    try {
      if (await processPresidentialSuccession(db, countryId, currentTurn)) promoted.push(countryId);
      else barred.push(countryId);
    } catch (err) {
      logger.error("Turn", `Executive succession promotion failed for ${countryId}`, err);
    }
  }
  if (promoted.length > 0) {
    await govCol.updateMany({ _id: { $in: promoted } }, { $unset: { succession: "" } });
    result.promoted = promoted.length;
  }
  // A deputy who is seated but barred from the office (term limit) cannot take over either.
  const barredDocs =
    barred.length > 0
      ? await govCol.find({ _id: { $in: barred } }, { projection: { succession: 1 } }).toArray()
      : [];
  const barredOps: typeof ops = [];
  const openByCountry = new Map(barredDocs.map((d) => [String(d._id), d.succession]));
  for (const countryId of barred) {
    const base = rules.get(countryId)?.rule;
    const open = openByCountry.get(countryId);
    if (!base || open?.fill !== "deputy_permanent") continue;
    const rule = deputyUnavailableRule(base);
    const vacancy = openExecutiveVacancy(rule, open.vacatedTurn);
    barredOps.push({
      updateOne: {
        filter: { _id: countryId },
        update: {
          $set: {
            "succession.fill": rule.fill,
            "succession.actingLabel": rule.actingLabel,
            "succession.actingUntilTurn": vacancy.actingUntilTurn,
            "succession.fillByTurn": vacancy.fillByTurn,
            updatedAt: now,
          },
        },
      },
    });
  }
  if (barredOps.length > 0) await govCol.bulkWrite(barredOps, { ordered: false });
  return result;
}

/** US presidential succession followed by the succession watcher for every other country. */
export async function processSuccessions(db: Db, currentTurn: number, now: Date): Promise<void> {
  await processPresidentialSuccession(db, COUNTRY_CONFIGS.US.id, currentTurn);
  await processExecutiveSuccession(db, currentTurn, now);
}
