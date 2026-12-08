import type { AnyBulkWriteOperation, Db } from "mongodb";
import {
  ALL_COUNTRY_IDS,
  COUNTRY_CONFIGS,
  getCountryConfig,
  getRegionalExecutiveOfficeKey,
  type CountryId,
} from "@/lib/constants/countries";
import { TURNS_PER_YEAR } from "@/lib/constants/calendar";
import {
  loadRuntimeCountryOffices,
  needsRuntimeOfficeMarkers,
} from "@/lib/countries/runtimeOffices";
import { resolveCountryOfficeLayout } from "@/lib/countries/rules/officeLayout";
import { getFiscalCalendarConfig } from "@/lib/countrySystems/fiscalCalendar";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { regionalBudgetsCollection } from "@/lib/db/repositories/regionalBudgets";
import { stateBudgetsCollection } from "@/lib/db/repositories/stateBudgets";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { billsCollection } from "@/lib/db/repositories/bills";
import { stateBillsCollection } from "@/lib/db/repositories/stateBills";
import { tableBaselineBills, type BaselineBillTarget } from "./baselineBills";
import { TurnMustStopError } from "@/lib/turn/turnMustStop";
import { hasPartyNppSeats } from "@/lib/legislature/rules/partyNppProposal";
import {
  US_APPROPRIATIONS,
  usesUSAppropriations,
  type USAppropriationId,
} from "./rules/usAppropriations";
import { fiscalPeriod } from "./rules";
import { automaticSupply, baselineBillPeriod, supplyOfficeRole } from "./rules/automaticSupply";
import { appropriationsStartTurn } from "./config";
import type { SupplyBudget } from "./service";

const jurisdiction = (country: string, state?: string) => JSON.stringify([country, state ?? null]);

export async function renewUnopposedSupply(db: Db, turn: number, preset?: string) {
  const activation = appropriationsStartTurn();
  if (activation === null || turn < activation) return 0;
  const yearBoundary = Object.values(COUNTRY_CONFIGS).some((country) => {
    const period = fiscalPeriod(turn, country.fiscalYearStartTurnInYear);
    return turn === period.periodStart || turn === period.nextPeriodStart - 1;
  });
  if (!yearBoundary && turn % 4 !== 0) return 0;
  const options = { projection: { _id: 1, countryId: 1, legislativeSupply: 1 } };
  const federal = federalBudgetCollection<SupplyBudget>(db);
  const states = stateBudgetsCollection<SupplyBudget>(db);
  const regions = regionalBudgetsCollection<SupplyBudget>(db);
  const priorBills = {
    category: "appropriations",
    "supplyPlan.periodStart": { $gte: Math.max(1, turn - TURNS_PER_YEAR) },
  };
  const priorFields = {
    countryId: 1,
    status: 1,
    "supplyPlan.periodStart": 1,
    "supplyPlan.kind": 1,
    "supplyPlan.packageId": 1,
  };
  const [nationalRows, stateRows, regionRows, humans, nationalBills, regionalBills] =
    await Promise.all([
      federal.find({}, options).toArray(),
      states.find({}, options).toArray(),
      regions.find({}, options).toArray(),
      electedOfficialsCollection(db)
        .find(
          { characterId: { $ne: null }, isNPP: { $ne: true } },
          { projection: { countryId: 1, state: 1, officeType: 1, seatsHeld: 1 } }
        )
        .toArray(),
      billsCollection(db).find(priorBills, { projection: priorFields }).toArray(),
      stateBillsCollection(db)
        .find(priorBills, { projection: { ...priorFields, stateId: 1 } })
        .toArray(),
    ]);
  const humanCountries = new Set(humans.map((seat) => seat.countryId ?? "US"));
  const runtimeCountries = ALL_COUNTRY_IDS.filter(
    (country) => humanCountries.has(country) && needsRuntimeOfficeMarkers(country, preset)
  );
  const runtime = new Map(
    await Promise.all(
      runtimeCountries.map(
        async (country) =>
          [country, (await loadRuntimeCountryOffices(db, country, preset)).config] as const
      )
    )
  );
  const configFor = (country: CountryId) =>
    runtime.get(country) ?? getCountryConfig(country, preset);
  const humanLegislatures = new Set<string>();
  const humanExecutives = new Set<string>();
  for (const official of humans) {
    const country = official.countryId ?? "US";
    if (!(country in COUNTRY_CONFIGS)) continue;
    const office = supplyOfficeRole(
      configFor(country),
      official.officeType,
      getRegionalExecutiveOfficeKey(country)
    );
    if (!office || (office.level === "regional" && !official.state)) continue;
    if (office.role === "legislator" && !hasPartyNppSeats(official.seatsHeld)) continue;
    const target = office.role === "executive" ? humanExecutives : humanLegislatures;
    target.add(jurisdiction(country, office.level === "regional" ? official.state : undefined));
  }
  const pending = new Map<string, Set<number>>();
  function record(key: string, period: number | undefined, packageId?: USAppropriationId) {
    if (packageId) key += ":" + packageId;
    if (period === undefined) return;
    let periods = pending.get(key);
    if (!periods) {
      periods = new Set();
      pending.set(key, periods);
    }
    periods.add(period);
  }
  for (const bill of nationalBills) {
    if (
      bill.supplyPlan?.kind === "continuation" &&
      (bill.supplyPlan.packageId || bill.status === "signed")
    )
      continue;
    record(
      jurisdiction(bill.countryId ?? "US"),
      bill.supplyPlan?.periodStart,
      bill.supplyPlan?.packageId
    );
  }
  for (const bill of regionalBills) {
    if (["signed", "enacted"].includes(bill.status) && bill.supplyPlan?.kind === "continuation")
      continue;
    record(jurisdiction(bill.countryId ?? "US", bill.stateId), bill.supplyPlan?.periodStart);
  }
  const regionalKeys = new Set(
    regionRows.map((row) => jurisdiction(row.countryId ?? "US", row._id))
  );
  const proposals: BaselineBillTarget[] = [];
  const ops = (rows: SupplyBudget[], local: boolean): AnyBulkWriteOperation<SupplyBudget>[] => {
    const updates: AnyBulkWriteOperation<SupplyBudget>[] = [];
    for (const row of rows) {
      const country = row.countryId ?? (local || row._id === "federal" ? "US" : row._id);
      if (!(country in COUNTRY_CONFIGS)) continue;
      const key = jurisdiction(country, local ? row._id : undefined);
      if (humanLegislatures.has(key)) continue;
      const shared = {
        turn,
        activation,
        fiscalStart: getFiscalCalendarConfig(country as CountryId).startTurnInYear,
        humanGovernment: humanExecutives.has(key),
        eligible: true,
        jurisdiction: key,
      };
      const countryId = country as CountryId;
      const packageIds = usesUSAppropriations({ countryId, stateId: local ? row._id : undefined })
        ? US_APPROPRIATIONS.map((bill) => bill.id)
        : [undefined];
      let state = row.legislativeSupply;
      for (const packageId of packageIds) {
        const pendingPeriods = new Set(pending.get(key));
        if (packageId)
          for (const period of pending.get(key + ":" + packageId) ?? []) pendingPeriods.add(period);
        const input = { ...shared, state, packageId, pendingPeriods };
        if (!shared.humanGovernment) {
          state = automaticSupply(input);
          continue;
        }
        const periodStart = baselineBillPeriod(input);
        if (periodStart === undefined) continue;
        const { config, lowerOfficeType } = resolveCountryOfficeLayout(configFor(countryId));
        const chamber = local ? config.subNationalChamber : config.legislature.lowerChamber;
        if (chamber && chamber.elected !== false && chamber.seats > 0) {
          proposals.push({
            countryId,
            stateId: local ? row._id : undefined,
            chamber: chamber.key,
            officeType: local ? chamber.key : lowerOfficeType,
            periodStart,
            packageId,
          });
        }
      }
      if (!state || state === row.legislativeSupply) continue;
      updates.push({
        updateOne: {
          filter: {
            _id: row._id,
            ...(row.countryId ? { countryId: row.countryId } : {}),
            "legislativeSupply.revision": row.legislativeSupply?.revision ?? { $exists: false },
          },
          update: { $set: { legislativeSupply: state } },
        },
      });
    }
    return updates;
  };
  const groups = [
    { collection: federal, updates: ops(nationalRows, false) },
    {
      collection: states,
      updates: ops(
        stateRows.filter((row) => !regionalKeys.has(jurisdiction(row.countryId ?? "US", row._id))),
        true
      ),
    },
    { collection: regions, updates: ops(regionRows, true) },
  ];
  for (const { collection, updates } of groups) {
    if (!updates.length) continue;
    const result = await collection.bulkWrite(updates);
    if (result.matchedCount !== updates.length)
      throw new TurnMustStopError(
        "legislativeSupply",
        new Error("Supply changed during automatic renewal.")
      );
  }
  const tabled = await tableBaselineBills(db, proposals, turn);
  return groups.reduce((total, group) => total + group.updates.length, tabled);
}
