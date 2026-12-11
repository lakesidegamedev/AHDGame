import { ObjectId } from "mongodb";
import { afterEach, expect, it, vi } from "vitest";
import { getNationalDocId } from "@/lib/constants/nationalScope";
import { getFiscalCalendarConfig } from "@/lib/countrySystems/fiscalCalendar";
import { createTransactionalMemoryDb } from "@/lib/test-utils/transactionalMemoryDb";
import { DE_NATIONAL_CONFIG } from "@/lib/countries/de/elections/billLifecycle";
import { JP_NATIONAL_CONFIG } from "@/lib/countries/jp/elections/billLifecycle";
import { UK_NATIONAL_CONFIG } from "@/lib/countries/uk/elections/billLifecycle";
import { runBillLifecycle } from "@/lib/turn/billLifecycle/engine";
import { fiscalPeriod } from "./rules";
import { loadSupplyDocket } from "./service";

vi.mock("@/lib/billEnactment", () => ({ onBillEnacted: vi.fn() }));
vi.mock("@/lib/legislationEffects", () => ({ applyLegislationEffect: vi.fn() }));

afterEach(() => vi.unstubAllEnvs());

it.each([
  { countryId: "UK", chamber: "commons", durationYears: 5, config: UK_NATIONAL_CONFIG },
  { countryId: "DE", chamber: "bundestag", durationYears: 4, config: DE_NATIONAL_CONFIG },
] as const)(
  "applies one $countryId multi-year omnibus appropriation after its chamber passes it",
  async ({ countryId, chamber, durationYears, config }) => {
    vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "1");
    const { db, memory } = createTransactionalMemoryDb();
    const turn = 100;
    const { periodStart } = fiscalPeriod(turn, getFiscalCalendarConfig(countryId).startTurnInYear);
    const programId = "public_clinics";
    const member = new ObjectId();
    const billId = new ObjectId();
    const now = new Date(0);
    memory.seed("federalBudget", [
      { _id: countryId, countryId },
      { _id: "federal", countryId: "US" },
    ]);
    memory.seed("enactedLaws", [
      {
        _id: new ObjectId(),
        countryId,
        scope: "national",
        legislationTypeId: programId,
        title: "Community clinics",
        budgetCategory: "healthcare",
        annualCostUsd: 100,
      },
    ]);
    memory.seed("electedOfficials", [
      {
        _id: new ObjectId(),
        countryId,
        officeType: chamber,
        nppId: member,
        isNPP: true,
        seatsHeld: 10,
      },
    ]);
    const bill = {
      countryId,
      stateId: getNationalDocId(countryId),
      originChamber: chamber,
      currentChamber: chamber,
      status: "active",
      category: "appropriations",
      title: `${durationYears}-Year Budget Bill`,
      votingEndsOnTurn: turn,
      votesFor: 0,
      votesAgainst: 0,
      votesAbstain: 0,
      coSponsors: [],
      supplyPlan: {
        kind: "omnibus",
        durationYears,
        escalation: { mode: "none" },
        periodStart,
        lines: [{ programId, percent: 125 }],
      },
    };
    const rejectedId = new ObjectId();
    memory.seed("bills", [{ ...bill, _id: rejectedId, votes: { [`npp_${member}`]: "against" } }]);
    const resolveVote = () => runBillLifecycle(db, config, now, turn, "2027-default", () => 0.99);
    expect((await resolveVote()).billsFailed).toBe(1);
    expect((await loadSupplyDocket(db, { countryId }, turn)).status).toBe("shutdown");
    await memory.collection("bills").insertOne({
      ...bill,
      _id: billId,
      votes: { [`npp_${member}`]: "for" },
    });
    expect((await resolveVote()).billsPassed).toBe(1);
    expect(await memory.collection("bills").findOne({ _id: billId })).toMatchObject({
      status: "signed",
      votesFor: 10,
      supplyOutcome: "enacted",
    });
    const docket = await loadSupplyDocket(db, { countryId }, turn);
    expect(docket.status).toBe("funded");
    expect(docket.omnibus?.enabled).toBe(true);
    expect(docket.omnibus?.durationYears).toBe(durationYears);
    expect(docket.programs.find((program) => program.programId === programId)?.percent).toBe(125);
    expect(await memory.collection("federalBudget").findOne({ _id: "federal" })).not.toHaveProperty(
      "legislativeSupply"
    );
    const budget = () => memory.collection("federalBudget").findOne({ _id: countryId });
    const signed = () => memory.collection("bills").findOne({ _id: billId });
    const beforeReplay = await Promise.all([budget(), signed()]);
    await resolveVote();
    expect(await Promise.all([budget(), signed()])).toEqual(beforeReplay);
  }
);

it("waits for the Sangiin before funding Japan after the Shugiin passes a 4-year omnibus bill", async () => {
  vi.stubEnv("AHD_APPROPRIATIONS_START_TURN", "1");
  const { db, memory } = createTransactionalMemoryDb();
  const countryId = "JP";
  const { periodStart } = fiscalPeriod(100, getFiscalCalendarConfig(countryId).startTurnInYear);
  const firstVote = periodStart + 1;
  const billId = new ObjectId();
  const lowerMember = new ObjectId();
  const upperMember = new ObjectId();
  memory.seed("federalBudget", [{ _id: countryId, countryId }]);
  memory.seed("electedOfficials", [
    {
      _id: new ObjectId(),
      countryId,
      officeType: "shugiin",
      nppId: lowerMember,
      isNPP: true,
      seatsHeld: 15,
    },
    {
      _id: new ObjectId(),
      countryId,
      officeType: "sangiin",
      nppId: upperMember,
      isNPP: true,
      seatsHeld: 3,
    },
  ]);
  memory.seed("bills", [
    {
      _id: billId,
      countryId,
      stateId: getNationalDocId(countryId),
      originChamber: "shugiin",
      currentChamber: "shugiin",
      status: "active",
      category: "appropriations",
      title: "Four-Year General Account Budget Bill",
      coSponsors: [],
      votingEndsOnTurn: firstVote,
      votesFor: 0,
      votesAgainst: 0,
      votesAbstain: 0,
      votes: { [`npp_${lowerMember}`]: "for" },
      supplyPlan: {
        kind: "omnibus",
        durationYears: 4,
        escalation: { mode: "none" },
        periodStart,
        lines: [],
      },
    },
  ]);
  const resolveVote = (turn: number) =>
    runBillLifecycle(db, JP_NATIONAL_CONFIG, new Date(0), turn, "2027-default");
  await resolveVote(firstVote);
  const bill = await memory.collection("bills").findOne({ _id: billId });
  expect(bill).toMatchObject({ status: "active_other", currentChamber: "sangiin", votesFor: 15 });
  expect((await loadSupplyDocket(db, { countryId }, firstVote)).status).toBe("shutdown");
  const secondVote = Number(bill?.otherChamberVotingEndsOnTurn);
  expect(secondVote).toBeGreaterThan(firstVote);
  await memory.collection("bills").updateOne(
    { _id: billId },
    {
      $set: { otherChamberVotes: { [`npp_${upperMember}`]: "for" } },
    }
  );
  await resolveVote(secondVote);
  expect(await memory.collection("bills").findOne({ _id: billId })).toMatchObject({
    status: "signed",
    otherChamberVotesFor: 3,
    supplyOutcome: "enacted",
  });
  const docket = await loadSupplyDocket(db, { countryId }, secondVote);
  expect(docket.status).toBe("funded");
  expect(docket.omnibus?.enabled).toBe(true);
  expect(docket.omnibus?.durationYears).toBe(4);
});
