/**
 * Run npx tsx scripts/sim/appropriations2027.ts 59351 against a local replica set
 * containing the seeded ahd_supply_2027 world. The source is read-only. The script
 * creates and drops a unique database for synthetic officeholders, votes and signatures.
 */
import assert from "node:assert/strict";
import { MongoClient, ObjectId, type Db, type Document, type ClientSession } from "mongodb";
import {
  US_APPROPRIATIONS,
  usAppropriationForProgram,
} from "@/lib/appropriations/rules/usAppropriations";
import { renewUnopposedSupply } from "@/lib/appropriations/automatic";
import { fiscalPeriod, supplyStatus, type SupplyPlan } from "@/lib/appropriations/rules";
import {
  enactSupplyBill,
  loadSupplyDocket,
  type SupplyBudget,
  type SupplyScope,
} from "@/lib/appropriations/service";
import { getCountryConfig, type CountryId } from "@/lib/constants/countries";
import { TURNS_PER_YEAR } from "@/lib/constants/calendar";
import { resolveCountryOfficeLayout } from "@/lib/countries/rules/officeLayout";
import { getFiscalCalendarConfig } from "@/lib/countrySystems/fiscalCalendar";
import { withSessionDb } from "@/lib/db/sessionDb";
import { processStateBillTimers } from "@/lib/turn/billLifecycle/regionalEngine";

const sourceName = "ahd_supply_2027";
const preset = "2027-default";
const national: SupplyScope = { countryId: "US" };
const texas: SupplyScope = { countryId: "US", stateId: "TX" };
const pennsylvania: SupplyScope = { countryId: "US", stateId: "PA" };
const scopeName = (s: SupplyScope) => s.countryId + (s.stateId ? "/" + s.stateId : "");
const categories = ["federalBudget", "stateBudgets", "regionalBudgets"] as const;
const fields: Record<string, string> = {
  gameState:
    "preset currentYear currentTurn resetWorldId resetVersionSeeds metricsSystemVersion legislationSystemVersion cabinetSystemVersion",
  federalBudget: "countryId currencyCode spending",
  stateBudgets:
    "countryId authorizedSpending spending regionalProgramSettlements financing.annualInterest",
  regionalBudgets:
    "countryId enactedBillCosts programSettlements subsidyCosts financing.annualInterest interestPayments",
  states: "countryId population gdp stateSenateSeats",
  enactedLaws:
    "countryId stateId scope legislationTypeId title budgetCategory budgetCost isGrant annualCostUsd gdpPerCapitaMultiplier annualCostPerCapita gdpCostFraction incomeCostFraction costModelV2 policyOptionIndex enactedAt repealedAt",
  statePolicies:
    "stateId countryId scope legislationTypeId policyOptionIndex policyOptionId enactedTurn enactedAt",
  legislationTypes:
    "name countryScope budgetCategory policyDomain isGrant policyOptions.id policyOptions.name policyOptions.annualCostPerCapita policyOptions.costModelV2 policyOptions.implementation.fundingSemantics administration.fundingSemantics",
};

async function copyReference(source: Db, db: Db, session: ClientSession) {
  const world = await source
    .collection<{
      _id: string;
      preset: string;
      currentYear: number;
      legislationSystemVersion: string;
      cabinetSystemVersion: string;
    }>("gameState")
    .findOne({ _id: "current" }, { session });
  assert.equal(world?.preset, preset);
  assert.equal(world?.currentYear, 2027);
  assert.equal(world?.legislationSystemVersion, "v1");
  assert.equal(world?.cabinetSystemVersion, "v1");
  for (const [name, columns] of Object.entries(fields)) {
    const projection = Object.fromEntries(columns.split(" ").map((field) => [field, 1]));
    const docs = await source.collection(name).find({}, { projection, session }).toArray();
    if (docs.length)
      assert.equal((await db.collection(name).insertMany(docs)).insertedCount, docs.length);
  }
  await db.collection("enactedLaws").createIndex({ scope: 1, stateId: 1, countryId: 1 });
  await db.collection("statePolicies").createIndex({ stateId: 1 });
}

async function readOwners(db: Db) {
  const budgets = await Promise.all(
    categories.map((name) =>
      db
        .collection<SupplyBudget>(name)
        .find({}, { projection: { countryId: 1, legislativeSupply: 1 } })
        .toArray()
    )
  );
  const owners = new Map<string, { scope: SupplyScope; budget: SupplyBudget }>();
  for (const [index, rows] of budgets.entries()) {
    for (const budget of rows) {
      assert(budget.countryId);
      const scope: SupplyScope = {
        countryId: budget.countryId as CountryId,
        ...(index === 0 ? {} : { stateId: budget._id }),
      };
      owners.set(scopeName(scope), { scope, budget });
    }
  }
  return owners;
}

async function seedOfficials(db: Db, scopes: SupplyScope[]) {
  const officials: Document[] = [],
    npps: Document[] = [];
  const pa = await db
    .collection<{ _id: string; stateSenateSeats: number }>("states")
    .findOne({ _id: "PA" }, { projection: { stateSenateSeats: 1 } });
  assert(pa && pa.stateSenateSeats > 0);
  for (const scope of scopes) {
    const config = getCountryConfig(scope.countryId, preset);
    const officeType = scope.stateId
      ? config.subNationalChamber?.key
      : resolveCountryOfficeLayout(config).lowerOfficeType;
    if (!officeType) continue;
    const manual =
      scopeName(scope) === scopeName(national) || scopeName(scope) === scopeName(texas);
    const seat = { countryId: scope.countryId, state: scope.stateId ?? null, officeType };
    if (manual) officials.push({ ...seat, characterId: new ObjectId(), isNPP: false });
    else {
      const _id = new ObjectId();
      npps.push({
        _id,
        name: "Fixture legislator " + scopeName(scope),
        countryId: scope.countryId,
        party: "1",
        retiredAt: null,
      });
      officials.push({
        ...seat,
        nppId: _id,
        isNPP: true,
        seatsHeld: scopeName(scope) === "US/PA" ? pa.stateSenateSeats : 1,
        characterId: null,
      });
    }
  }
  officials.push(
    { countryId: "US", officeType: "president", characterId: new ObjectId() },
    { countryId: "US", officeType: "governor", state: "PA", characterId: new ObjectId() },
    { countryId: "JP", officeType: "centralBankChair", characterId: new ObjectId() }
  );
  await db.collection("npps").insertMany(npps);
  await db.collection("electedOfficials").insertMany(officials);
  return npps.length;
}

async function sign(db: Db, scope: SupplyScope, turn: number, plan: SupplyPlan, billId?: ObjectId) {
  const id = billId ?? new ObjectId();
  await withSessionDb(db, async (tx) => {
    const bills = tx.collection(scope.stateId ? "stateBills" : "bills");
    if (!billId)
      await bills.insertOne({
        _id: id,
        countryId: scope.countryId,
        category: "appropriations",
        status: "enrolled",
        supplyPlan: plan,
      });
    const prior = scope.stateId ? "passed" : "enrolled";
    const vote = await bills.updateOne(
      { _id: id, status: prior },
      { $set: { status: scope.stateId ? "enacted" : "signed", supplyOutcome: "enacted" } }
    );
    assert.equal(vote.matchedCount, 1);
    assert.equal(await enactSupplyBill(tx, scope, turn, id.toString(), plan), "enacted");
    assert.equal(await enactSupplyBill(tx, scope, turn, id.toString(), plan), "alreadyEnacted");
  });
}

async function rehearse(db: Db) {
  const owners = await readOwners(db);
  assert.equal(owners.size, 215);
  const scopes = [...owners.values()].map((r) => r.scope);
  assert.equal(scopes.filter((s) => !s.stateId).length, 22);
  const nppSeats = await seedOfficials(db, scopes);
  const fiscalStarts = new Map(
    scopes.map((s) => [s.countryId, getFiscalCalendarConfig(s.countryId).startTurnInYear])
  );
  const first = fiscalPeriod(1, fiscalStarts.get("US")!).nextPeriodStart;
  const through =
    Math.max(...[...fiscalStarts.values()].map((f) => fiscalPeriod(1, f).nextPeriodStart)) +
    2 * TURNS_PER_YEAR -
    1;
  const openingDocket = await loadSupplyDocket(db, national, 1);
  const opening = openingDocket.programs;
  const booked = await db
    .collection<{ _id: string; spending: { total: number } }>("federalBudget")
    .findOne({ _id: "federal" }, { projection: { "spending.total": 1 } });
  assert.equal(openingDocket.statement.baselineTotal, booked?.spending?.total);
  assert(openingDocket.statement.baselineTotal && openingDocket.statement.baselineTotal > 0);
  assert(openingDocket.statement.lines.some((line) => line.id === "interest"));
  assert(openingDocket.statement.lines.some((line) => line.id === "grants"));
  const chosen = opening.find((p) => p.programId === "us.health.outcomes.primary");
  assert(
    chosen && !chosen.protected,
    "Hospitals and medical research must be eligible for annual funding."
  );
  const healthBill = usAppropriationForProgram(chosen.programId);
  assert.equal(openingDocket.packages?.length, 12);
  const covered = opening.find((p) => p.programId === "us.health.universalCare.primary");
  assert(covered?.protected, "Public health coverage must have standing protection.");
  const family = opening.find((p) => p.programId === "us.society.familyStability.primary");
  assert(family?.protected, "Family allowances must have standing protection.");
  const openingRosters = new Map<string, string>();
  const federalHealth: {
    turn: number;
    status: string;
    hospitals: number;
    coverage: number;
    familyBenefits: number;
  }[] = [];
  let docketChecks = 0,
    ownerChecks = 0,
    minimumOpen = owners.size;
  const gaps = new Map<string, number[]>();
  const paSigned: number[] = [];
  const reportTurns = new Set([1, first, first + 4, first + 6, first + TURNS_PER_YEAR, through]);
  for (let turn = 1; turn <= through; turn++) {
    await db
      .collection<{ _id: string; currentTurn: number }>("gameState")
      .updateOne({ _id: "current" }, { $set: { currentTurn: turn } });
    if (turn === first - 1) {
      for (const { id: packageId } of US_APPROPRIATIONS)
        await sign(db, national, turn, {
          periodStart: first,
          packageId,
          kind: packageId === healthBill ? "continuation" : "annual",
          lines: [],
        });
    }
    if (turn === first + 6)
      await sign(db, national, turn, {
        periodStart: first,
        packageId: healthBill,
        kind: "annual",
        lines: [{ programId: chosen.programId, percent: 60 }],
      });
    if (turn === first + TURNS_PER_YEAR - 1 || turn === first + 2 * TURNS_PER_YEAR - 1)
      for (const { id: packageId } of US_APPROPRIATIONS)
        await sign(db, national, turn, {
          packageId,
          periodStart: turn + 1,
          kind: "annual",
          lines: [],
        });
    await renewUnopposedSupply(db, turn, preset);
    const due = await db
      .collection<{ _id: ObjectId; supplyPlan: SupplyPlan }>("stateBills")
      .findOne({
        countryId: "US",
        stateId: "PA",
        status: "active",
        votingEndsOnTurn: { $lte: turn },
      });
    if (due) {
      await processStateBillTimers(new Date(Date.UTC(2027, 0, 1) + turn * 3_600_000), undefined, {
        db,
        currentTurn: turn,
        preset,
      });
      assert(await db.collection("stateBills").findOne({ _id: due._id, status: "passed" }));
      await sign(db, pennsylvania, turn, due.supplyPlan, due._id);
      paSigned.push(turn);
    }
    const current = await readOwners(db);
    assert.equal(current.size, 215);
    let open = 0;
    for (const [key, { scope, budget }] of current) {
      const state = supplyStatus(
        budget.legislativeSupply,
        turn,
        1,
        fiscalStarts.get(scope.countryId)!
      );
      const lapse =
        (key === "US/TX" && turn >= first) ||
        (key === scopeName(national) && turn >= first + 4 && turn < first + 6);
      assert.equal(
        state.status === (key === scopeName(national) ? "partial" : "shutdown"),
        lapse,
        `${key} turn ${turn} unexpectedly ${state.status}`
      );
      if (lapse) {
        const sequence = gaps.get(key) ?? [];
        sequence.push(turn);
        gaps.set(key, sequence);
      } else open++;
      ownerChecks++;
    }
    minimumOpen = Math.min(minimumOpen, open);
    if (!reportTurns.has(turn)) continue;
    for (let offset = 0; offset < scopes.length; offset += 12) {
      await Promise.all(
        scopes.slice(offset, offset + 12).map(async (scope) => {
          const docket = await loadSupplyDocket(db, scope, turn);
          const state = current.get(scopeName(scope))!.budget.legislativeSupply;
          assert.equal(
            docket.status,
            supplyStatus(state, turn, 1, fiscalStarts.get(scope.countryId)!).status
          );
          for (const p of docket.programs) {
            if (p.protected) assert.equal(p.percent, 100, p.title);
            else if (docket.status === "shutdown") assert.equal(p.percent, 0, p.title);
          }
          const roster = JSON.stringify(
            docket.programs.map((p) => [p.programId, p.protected, p.title])
          );
          const key = scopeName(scope);
          if (turn === 1) openingRosters.set(key, roster);
          else assert.equal(roster, openingRosters.get(key), key);
          if (key === scopeName(national)) {
            const rate = (id: string) => {
              const row = docket.programs.find((p) => p.programId === id);
              assert(row, id);
              return row.percent;
            };
            const hospitals = rate(chosen.programId),
              coverage = rate(covered.programId),
              familyBenefits = rate(family.programId);
            assert.equal(hospitals, turn >= first + 6 ? 60 : docket.status === "partial" ? 0 : 100);
            assert.equal(coverage, 100);
            assert.equal(familyBenefits, 100);
            federalHealth.push({
              turn,
              status: docket.status,
              hospitals,
              coverage,
              familyBenefits,
            });
          }
          docketChecks++;
        })
      );
    }
  }
  assert.deepEqual([...gaps.keys()].sort(), ["US", "US/TX"]);
  assert.equal(gaps.get("US")?.length, 2);
  assert(paSigned.length >= 2);
  assert.equal((await loadSupplyDocket(db, texas, through)).status, "shutdown");
  return {
    preset,
    nationalBudgets: 22,
    regionalBudgets: 193,
    syntheticNppSeats: nppSeats,
    through,
    firstFiscalStart: first,
    ownerChecks,
    docketChecks,
    alwaysActive: owners.size - gaps.size,
    minimumActive: minimumOpen,
    activeAtEnd: owners.size - 1,
    protectedRate: 100,
    fundingGaps: [...gaps].map(([scope, turns]) => ({
      scope,
      from: turns[0],
      through: turns.at(-1),
      turns: turns.length,
    })),
    recovered: { scope: "US", turn: first + 6, program: chosen.title, percent: 60 },
    protectedExamples: [covered.title, family.title],
    federalHealth,
    pennsylvaniaGovernorSignatures: paSigned,
  };
}

async function main() {
  const port = Number(process.argv[2]);
  assert(Number.isInteger(port) && port > 0 && port < 65536, "Pass the local replica-set port.");
  const name = "supply_2027_rehearsal_" + new ObjectId().toHexString();
  const address = new URL("mongodb://127.0.0.1");
  address.port = String(port);
  address.searchParams.set("directConnection", "true");
  process.env.AHD_APPROPRIATIONS_START_TURN = "1";
  process.env.MONGODB_URI = address.toString();
  process.env.MONGODB_DB = name;
  const client = await MongoClient.connect(address.toString(), { serverSelectionTimeoutMS: 5000 });
  const db = client.db(name);
  try {
    assert((await db.admin().command({ hello: 1 })).setName, "A replica set is required.");
    await client.withSession({ snapshot: true }, (session) =>
      copyReference(client.db(sourceName), db, session)
    );
    console.log(JSON.stringify(await rehearse(db), null, 2));
  } finally {
    try {
      await db.dropDatabase();
    } finally {
      await client.close();
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
