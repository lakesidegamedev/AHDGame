import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb, type MockDb } from "@/lib/test-utils/mockDb";
import { withInjectedCrash } from "@/lib/test-utils/faultyDb";
import { resumeSettlement, settleTransition } from "../settlementJournal";
import { oid } from "../rules/boundary";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import type { Corporation } from "@/lib/db/types/corporation";
import type { BankCharter } from "@/lib/db/types/bank";
import { CORPORATION_FOUNDING_COST } from "@/lib/constants/corporations";
import { MONEY_MOVE_COLLECTION } from "../moneyMove";
import { emitBankingAuditEvent } from "../auditEvents";
import { CHARTER_CAPITAL_FOUNDING_MULTIPLE } from "../charter";
import { getEraUnitScale } from "@/lib/constants/sectorSeedEra";
import { getGdpAnchorRate } from "@/lib/currency/gdpAnchorRate";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("../auditEvents", () => ({ emitBankingAuditEvent: vi.fn() }));

function makeCorp(overrides: Partial<Corporation> = {}): Corporation {
  return {
    _id: new ObjectId(),
    name: "Test Bank Corp",
    type: "financial",
    liquidCapital: 50_000_000,
    liquidCurrencyCode: "USD",
    countryId: "US",
    ceoId: new ObjectId(),
    userId: new ObjectId(),
    headquartersState: "CA",
    ...overrides,
  } as unknown as Corporation;
}

describe("banking charter", () => {
  let db: MockDb;

  beforeEach(async () => {
    vi.clearAllMocks();
    db = createMockDb();
    const { getDb } = await import("@/lib/mongodb");
    vi.mocked(getDb).mockResolvedValue(db as unknown as Db);

    // Materialize collections before stubbing (lazy createMockDb).
    db.collection("gameConfig");
    db.collection("gameState");
    db.collection("corporateSectors");
    db.collection("corporations");
    db.collection("bankingLaws");
    db.collectionMocks.bankingLaws!.findOne.mockResolvedValue(null);

    db.collectionMocks.gameConfig!.findOne.mockResolvedValue({
      _id: "default",
      privateBankingEnabled: true,
      // Default the advanced-charter gate open so the separation-law tests
      // exercise the jurisdiction logic; the gate has its own tests below.
    });
    db.collectionMocks.gameState!.findOne.mockResolvedValue({
      _id: "current",
      preset: "2019-default",
      currentTurn: 42,
    });
    db.collectionMocks.corporateSectors!.findOne.mockResolvedValue({
      _id: new ObjectId(),
      sectorType: "financial",
    });
  });

  async function importCharter() {
    return import("../charter");
  }

  describe("getCharterCapitalRequirement", () => {
    it("returns the charter multiple of founding cost / eraUnitScale / gdpAnchorRate (never a flat constant)", async () => {
      const { getCharterCapitalRequirement } = await importCharter();
      const required = await getCharterCapitalRequirement(db as unknown as Db, "USD");
      const scale = getEraUnitScale("2019-default");
      const rate = getGdpAnchorRate("US", "2019-default");
      expect(required).toBe(
        Math.max(
          1,
          Math.round((CORPORATION_FOUNDING_COST * CHARTER_CAPITAL_FOUNDING_MULTIPLE) / scale / rate)
        )
      );
      expect(required).not.toBe(CORPORATION_FOUNDING_COST);
    });

    it("reads the preset once when quoting the bank console charter choices", async () => {
      const { loadCharterCapitalRequirements, checkCharterEligibility } = await importCharter();
      const requirements = await loadCharterCapitalRequirements(db as unknown as Db, "USD");
      expect(requirements.retail).toBeGreaterThan(requirements.investment);
      expect(requirements.universal).toBe(requirements.retail);
      const corporation = makeCorp({ liquidCapital: 0 });
      for (const type of ["retail", "investment", "universal"] as const) {
        const result = await checkCharterEligibility(
          db as unknown as Db,
          corporation,
          type,
          "USD",
          {
            capitalRequirements: requirements,
          }
        );
        expect(result.requirement).toBe(requirements[type]);
        expect(result.eligible).toBe(false);
        expect(result.reasons).toContain(
          `Insufficient treasury: need ${requirements[type].toLocaleString()} USD posted capital`
        );
      }
      const presetReads = db.collectionMocks.gameState!.findOne.mock.calls.filter(
        ([, options]) => JSON.stringify(options?.projection) === JSON.stringify({ preset: 1 })
      );
      expect(presetReads).toHaveLength(1);
    });

    it("reloads the preset for each independent capital requirement", async () => {
      const { getCharterCapitalRequirement } = await importCharter();
      const modern = await getCharterCapitalRequirement(db as unknown as Db, "USD");
      db.collectionMocks.gameState!.findOne.mockResolvedValue({ preset: "1953-default" });
      const historical = await getCharterCapitalRequirement(db as unknown as Db, "USD");
      expect(historical).toBeLessThan(modern);
      expect(db.collectionMocks.gameState!.findOne).toHaveBeenCalledTimes(2);
    });

    it("deflates for a 1953 world via era unit scale", async () => {
      db.collectionMocks.gameState!.findOne.mockResolvedValue({
        _id: "current",
        preset: "1953-default",
        currentTurn: 1,
      });
      const { getCharterCapitalRequirement } = await importCharter();
      const required = await getCharterCapitalRequirement(db as unknown as Db, "USD");
      const scale = getEraUnitScale("1953-default");
      expect(scale).toBeGreaterThan(1);
      expect(required).toBe(
        Math.max(
          1,
          Math.round((CORPORATION_FOUNDING_COST * CHARTER_CAPITAL_FOUNDING_MULTIPLE) / scale)
        )
      );
      expect(required).toBeLessThan(CORPORATION_FOUNDING_COST * CHARTER_CAPITAL_FOUNDING_MULTIPLE);
    });
  });

  describe("getLegalCharterTypes (per-country separation law)", () => {
    async function importSeparationLaw() {
      return import("../separationLaw");
    }

    it.each([1991, 1998, 1999])("uses live US law defaults in year %s", async (year) => {
      db.collectionMocks.gameState!.findOne.mockResolvedValue({
        _id: "current",
        preset: "1991-default",
        currentYear: year,
        currentTurn: 1,
      });
      const { getLegalCharterTypes } = await importSeparationLaw();
      await expect(getLegalCharterTypes(db as unknown as Db, "US")).resolves.toEqual(
        year < 1999 ? ["retail", "investment"] : ["retail", "investment", "universal"]
      );
    });

    it("allows universal in a modern world with no enacted law", async () => {
      const { getLegalCharterTypes } = await importSeparationLaw();
      await expect(getLegalCharterTypes(db as unknown as Db, "US")).resolves.toEqual([
        "retail",
        "investment",
        "universal",
      ]);
    });

    it("defaults to separation in a historical era with no enacted law", async () => {
      db.collectionMocks.gameState!.findOne.mockResolvedValue({
        _id: "current",
        preset: "1953-default",
        currentTurn: 1,
        currentYear: 1953,
      });
      const { getLegalCharterTypes } = await importSeparationLaw();
      await expect(getLegalCharterTypes(db as unknown as Db, "US")).resolves.toEqual([
        "retail",
        "investment",
      ]);
    });

    it("allows universal in a historical era when the country repealed separation", async () => {
      db.collectionMocks.gameState!.findOne.mockResolvedValue({
        _id: "current",
        preset: "1953-default",
        currentTurn: 1,
        currentYear: 1953,
      });
      db.collectionMocks.bankingLaws!.findOne.mockResolvedValue({
        _id: "US",
        separation: "universal",
        enactedTurn: 5,
      });
      const { getLegalCharterTypes } = await importSeparationLaw();
      const types = await getLegalCharterTypes(db as unknown as Db, "US");
      expect(types).toContain("universal");
    });

    it("enforces an enacted separation law even in a modern world", async () => {
      db.collectionMocks.bankingLaws!.findOne.mockResolvedValue({
        _id: "US",
        separation: "separated",
        enactedTurn: 5,
      });
      const { getLegalCharterTypes } = await importSeparationLaw();
      await expect(getLegalCharterTypes(db as unknown as Db, "US")).resolves.toEqual([
        "retail",
        "investment",
      ]);
    });

    it("offers no charters in a command economy", async () => {
      db.collectionMocks.gameState!.findOne.mockResolvedValue({
        _id: "current",
        preset: "1953-default",
        currentTurn: 1,
        currentYear: 1953,
      });
      db.collectionMocks.gameConfig!.findOne.mockResolvedValue({
        _id: "default",
        privateBankingEnabled: true,
        commandEconomyEnabled: true,
      });
      const { getLegalCharterTypes } = await importSeparationLaw();
      await expect(getLegalCharterTypes(db as unknown as Db, "RU")).resolves.toEqual([]);
    });
  });

  describe("checkCharterEligibility", () => {
    it.each(["retail", "investment", "universal"] as const)(
      "checks sponsored funds for a proposed %s charter",
      async (type) => {
        db.collection("indexFunds");
        db.collectionMocks.indexFunds!.countDocuments.mockResolvedValue(1);
        const { checkCharterEligibility } = await importCharter();
        const result = await checkCharterEligibility(db as unknown as Db, makeCorp(), type, "USD");
        expect(result.eligible).toBe(type !== "retail");
      }
    );
    it("blocks switching a fund manager to retail", async () => {
      db.collection("indexFunds");
      db.collectionMocks.indexFunds!.countDocuments.mockResolvedValue(1);
      const { previewCharterSwitch } = await importCharter();
      const corp = makeCorp({
        bankCharter: {
          type: "investment",
          status: "active",
          currency: "USD",
          charteredTurn: 1,
          postedCapital: 1000000,
          totalDeposits: 0,
        } as BankCharter,
      });
      const result = await previewCharterSwitch(db as unknown as Db, corp, "retail", 42);
      expect(result.allowed).toBe(false);
      expect(result.blockers).toContain("sponsored_funds");
    });

    it("fails when private banking flag is off", async () => {
      db.collectionMocks.gameConfig!.findOne.mockResolvedValue({
        _id: "default",
        privateBankingEnabled: false,
      });
      const { checkCharterEligibility } = await importCharter();
      const result = await checkCharterEligibility(
        db as unknown as Db,
        makeCorp(),
        "retail",
        "USD"
      );
      expect(result.eligible).toBe(false);
      expect(result.reasons.some((r) => /not enabled/i.test(r))).toBe(true);
    });

    it("fails when corp has no financial sector", async () => {
      db.collectionMocks.corporateSectors!.findOne.mockResolvedValue(null);
      const { checkCharterEligibility } = await importCharter();
      const result = await checkCharterEligibility(
        db as unknown as Db,
        makeCorp(),
        "retail",
        "USD"
      );
      expect(result.eligible).toBe(false);
      expect(result.reasons.some((r) => /financial sector/i.test(r))).toBe(true);
    });

    it("fails when treasury is insufficient", async () => {
      const { checkCharterEligibility, getCharterCapitalRequirement } = await importCharter();
      const requirement = await getCharterCapitalRequirement(db as unknown as Db, "USD");
      const result = await checkCharterEligibility(
        db as unknown as Db,
        makeCorp({ liquidCapital: requirement - 1 }),
        "retail",
        "USD"
      );
      expect(result.eligible).toBe(false);
      expect(result.reasons.some((r) => /Insufficient treasury/i.test(r))).toBe(true);
    });

    it("fails for a universal charter under an era-default separation law", async () => {
      db.collectionMocks.gameState!.findOne.mockResolvedValue({
        _id: "current",
        preset: "1953-default",
        currentTurn: 1,
        currentYear: 1953,
      });
      const { checkCharterEligibility } = await importCharter();
      const result = await checkCharterEligibility(
        db as unknown as Db,
        makeCorp({ liquidCapital: 1_000_000_000 }),
        "universal",
        "USD"
      );
      expect(result.eligible).toBe(false);
      expect(result.reasons.some((r) => /separation|universal/i.test(r))).toBe(true);
    });

    it("fails when an active charter already exists", async () => {
      const { checkCharterEligibility } = await importCharter();
      const result = await checkCharterEligibility(
        db as unknown as Db,
        makeCorp({
          bankCharter: {
            type: "retail",
            status: "active",
            currency: "USD",
            charteredTurn: 1,
            postedCapital: 10_000_000,
            cashReserves: 10_000_000,
            depositOffset: 0,
            lendingOffset: 0,
          },
        }),
        "retail",
        "USD"
      );
      expect(result.eligible).toBe(false);
      expect(result.reasons.some((r) => /already has an active/i.test(r))).toBe(true);
    });

    it("passes when all objective criteria are met", async () => {
      const { checkCharterEligibility } = await importCharter();
      const result = await checkCharterEligibility(
        db as unknown as Db,
        makeCorp(),
        "retail",
        "USD"
      );
      expect(result).toEqual({ eligible: true, reasons: [], requirement: expect.any(Number) });
    });
  });

  describe("issueCharter", () => {
    const revoked = (): BankCharter => ({
      type: "retail",
      status: "revoked",
      currency: "USD",
      charteredTurn: 10,
      postedCapital: 10_000_000,
      cashReserves: 0,
      totalLoans: 999,
      depositOffset: 0,
      lendingOffset: 0,
    });
    function charterWorld(corp: Corporation) {
      const memory = createInMemoryDb();
      memory.seed("corporations", [{ ...corp }]);
      memory.seed("gameConfig", [{ _id: "default", privateBankingEnabled: true }]);
      memory.seed("gameState", [{ _id: "current", preset: "2019-default", currentTurn: 42 }]);
      memory.seed("corporateSectors", [
        { _id: new ObjectId(), corporationId: corp._id, sectorType: "financial" },
      ]);
      return memory;
    }
    it("does not carry closed charter loans into a reissued charter", async () => {
      const corp = makeCorp({ bankCharter: revoked() });
      const memory = charterWorld(corp);
      const rows = [
        { borrowerType: "corporation", status: "current", outstanding: 400 },
        { borrowerType: "character", status: "arrears", outstanding: 600 },
        { borrowerType: "npcBulk", status: "current", outstanding: 200 },
        { borrowerType: "corporation", status: "pending", outstanding: 900 },
        { borrowerType: "corporation", status: "defaulted", outstanding: 800 },
        { borrowerType: "npcBulk", status: "repaid", outstanding: 700 },
        { borrowerType: "corporation", status: "rejected", outstanding: 500 },
      ].map((loan) => ({
        _id: new ObjectId(),
        bankCorporationId: corp._id,
        originatedTurn: 11,
        ...loan,
      }));
      memory.seed("bankLoans", rows);
      const database = memory as unknown as Db;
      const { issueCharter } = await importCharter();
      const result = await issueCharter(database, corp._id, "retail", "USD");
      expect(result).toMatchObject({ ok: true, charter: { totalLoans: 0 } });
      expect(memory.collection("bankLoans").docs).toEqual(rows);
      expect(await database.collection("corporations").findOne({ _id: corp._id })).toMatchObject({
        liquidCapital: 50_000_000 - (result.ok ? result.postedCapital : 0),
        bankCharter: { totalLoans: 0 },
      });
    });
    it("rejects same-turn recharter so charteredTurn remains a unique epoch", async () => {
      const corp = makeCorp({ bankCharter: { ...revoked(), charteredTurn: 42 } });
      const memory = charterWorld(corp);
      const database = memory as unknown as Db;
      const { issueCharter } = await importCharter();

      const result = await issueCharter(database, corp._id, "retail", "USD");

      expect(result.ok).toBe(false);
      if (!result.ok)
        expect(result.reasons).toContain("A bank can be rechartered starting next turn");
      expect(await database.collection("corporations").findOne({ _id: corp._id })).toMatchObject({
        bankCharter: { status: "revoked", charteredTurn: 42 },
      });
    });
    it("waits for failed estate resolution before rechartering", async () => {
      const failed: BankCharter = { ...revoked(), status: "failed" };
      const corp = makeCorp({ bankCharter: failed });
      const database = charterWorld(corp) as unknown as Db;
      const { issueCharter } = await importCharter();

      const result = await issueCharter(database, corp._id, "retail", "USD");

      expect(result.ok).toBe(false);
      if (!result.ok)
        expect(result.reasons).toContain("Resolve the failed bank estate before rechartering");
      expect(await database.collection("corporations").findOne({ _id: corp._id })).toMatchObject({
        bankCharter: { status: "failed", charteredTurn: 10 },
      });
    });
    it("rejects a stale reissue quote when a competing issuance and loan land after the book read", async () => {
      const corp = makeCorp({ bankCharter: revoked() });
      const borrower = makeCorp({ liquidCapital: 0 });
      const memory = charterWorld(corp);
      memory.collection("corporations").docs.push({ ...borrower });
      memory.seed("bankLoans", [
        {
          _id: new ObjectId(),
          bankCorporationId: corp._id,
          borrowerType: "corporation",
          status: "current",
          outstanding: 400,
          charteredTurn: 10,
          originatedTurn: 11,
        },
      ]);
      const database = memory as unknown as Db;
      const { issueCharter, getCharterCapitalRequirement } = await importCharter();
      const requirement = await getCharterCapitalRequirement(database, "USD");
      const collection = memory.collection("bankLoans");
      const originalFind = collection.find.bind(collection);
      vi.spyOn(collection, "find").mockImplementationOnce((filter) => {
        const cursor = originalFind(filter);
        return {
          ...cursor,
          toArray: async () => {
            const quoted = await cursor.toArray();
            expect((await issueCharter(database, corp._id, "retail", "USD")).ok).toBe(true);
            const competing = await settleTransition(database, {
              key: "concurrent-loan",
              kind: "loan_origination",
              turn: 42,
              currency: "USD",
              legs: [
                {
                  kind: "debit",
                  amount: 100,
                  collection: "corporations",
                  filter: { _id: oid(corp._id.toHexString()), "bankCharter.status": "active" },
                  path: "bankCharter.cashReserves",
                  note: "loan vault debit",
                },
                {
                  kind: "credit",
                  amount: 100,
                  collection: "corporations",
                  filter: { _id: oid(borrower._id.toHexString()) },
                  path: "liquidCapital",
                  note: "borrower proceeds",
                },
              ],
              projections: [
                {
                  collection: "bankLoans",
                  insert: {
                    _id: oid(new ObjectId().toHexString()),
                    bankCorporationId: oid(corp._id.toHexString()),
                    charteredTurn: 42,
                    borrowerType: "corporation",
                    status: "current",
                    outstanding: 100,
                    originatedTurn: 42,
                  },
                  note: "funded loan",
                },
                {
                  collection: "corporations",
                  filter: { _id: oid(corp._id.toHexString()) },
                  update: { $inc: { "bankCharter.totalLoans": 100 } },
                  note: "loan exposure",
                },
              ],
              event: { kind: "loan.originated", command: "bank.loan.originate" },
            });
            expect(competing.status).toBe("applied");
            return quoted;
          },
        };
      });
      expect((await issueCharter(database, corp._id, "retail", "USD")).ok).toBe(false);
      expect(await database.collection("corporations").findOne({ _id: corp._id })).toMatchObject({
        liquidCapital: 50_000_000 - requirement,
        bankCharter: { status: "active", totalLoans: 100, cashReserves: requirement - 100 },
      });
      expect(
        await database.collection("corporations").findOne({ _id: borrower._id })
      ).toMatchObject({ liquidCapital: 100 });
      expect(memory.collection("bankLoans").docs).toHaveLength(2);
    });
    it("journals both capital legs and publishes one fully funded charter, including retry", async () => {
      const corp = makeCorp({ liquidCapital: 50_000_000 });
      const memory = charterWorld(corp);
      const database = memory as unknown as Db;
      const { issueCharter, getCharterCapitalRequirement } = await importCharter();
      const requirement = await getCharterCapitalRequirement(database, "USD");
      const result = await issueCharter(database, corp._id, "retail", "USD");
      expect(result).toMatchObject({ ok: true });
      const after = await database.collection("corporations").findOne({ _id: corp._id });
      expect(after).toMatchObject({
        liquidCapital: 50_000_000 - requirement,
        bankCharter: {
          cashReserves: requirement,
          postedCapital: requirement,
          status: "active",
          depositOffset: -1.75,
          lendingOffset: 4.125,
        },
      });
      const receipt = await database
        .collection(MONEY_MOVE_COLLECTION)
        .findOne({ kind: "bank_charter_capital" });
      expect(emitBankingAuditEvent).toHaveBeenCalledWith(
        expect.objectContaining({ kind: "charter.issued", settlementId: receipt?._id }),
        database
      );
      expect(Object.keys(result).sort()).toEqual(["charter", "ok", "postedCapital"]);
      expect(receipt).toMatchObject({
        status: "applied",
        legs: [
          { kind: "debit", amount: requirement, applied: true },
          { kind: "credit", amount: requirement, applied: true },
        ],
      });
      expect((await issueCharter(database, corp._id, "retail", "USD")).ok).toBe(false);
      expect(await database.collection("corporations").findOne({ _id: corp._id })).toEqual(after);
    });
    it.each([false, true])(
      "recovers actual issuance around its atomic capital write (after=%s)",
      async (afterWrite) => {
        const corp = makeCorp({ liquidCapital: 50_000_000 });
        const memory = charterWorld(corp);
        const database = memory as unknown as Db;
        const fault = withInjectedCrash(memory, {
          collection: "corporations",
          op: "updateOne",
          onCall: 1,
          afterWrite,
        });
        const { issueCharter, getCharterCapitalRequirement } = await importCharter();
        const required = await getCharterCapitalRequirement(database, "USD");
        await expect(issueCharter(fault.db, corp._id, "retail", "USD")).rejects.toThrow();
        const receipt = await database
          .collection<{ _id: string }>(MONEY_MOVE_COLLECTION)
          .findOne({ kind: "bank_charter_capital" });
        expect(receipt).not.toBeNull();
        await resumeSettlement(database, receipt!._id);
        await resumeSettlement(database, receipt!._id);
        expect(await database.collection("corporations").findOne({ _id: corp._id })).toMatchObject({
          liquidCapital: 50_000_000 - required,
          bankCharter: { status: "active", cashReserves: required },
        });
      }
    );
    it("archives the resolved prior charter and preserves its cash boundary on reissue", async () => {
      const oldCharter: BankCharter = {
        type: "retail",
        status: "revoked",
        currency: "USD",
        charteredTurn: 10,
        postedCapital: 10_000_000,
        cashReserves: 0,
        depositOffset: 0,
        lendingOffset: 0,
        revokedTurn: 20,
        revokedReason: "prior revoke",
      };
      const corp = makeCorp({ liquidCapital: 50_000_000, bankCharter: oldCharter });
      const database = charterWorld(corp) as unknown as Db;
      const { issueCharter } = await importCharter();
      expect((await issueCharter(database, corp._id, "retail", "USD")).ok).toBe(true);
      const archived = await database
        .collection("bankCharterHistory")
        .findOne({ corporationId: corp._id });
      expect(archived).toMatchObject({
        reason: "recharter",
        archivedTurn: 42,
        charter: { status: "revoked", revokedReason: "prior revoke" },
      });
    });
  });

  describe("revokeCharter", () => {
    /**
     * State-based, because the bug these cover (ticket 1093) was invisible to a
     * call-shape assertion: the revoke wrote exactly the fields it meant to and
     * still stranded every depositor and every unit of cash on a dead charter.
     */
    function makeRevokeWorld(charter: Record<string, unknown>, depositorSavings = 0) {
      const memory = createInMemoryDb();
      const corpId = new ObjectId();
      memory.seed("corporations", [
        {
          _id: corpId,
          name: "Test Bank Corp",
          type: "financial",
          countryId: "US",
          liquidCapital: 5_000_000,
          bankCharter: charter,
        },
      ]);
      memory.seed("centralBanks", [{ _id: "US", externalBroadMoney: 100_000_000 }]);
      memory.seed("gameState", [{ _id: "current", preset: "2019-default", currentTurn: 42 }]);
      memory.seed("depositInsuranceFunds", [{ _id: "USD", balance: 0 }]);
      if (depositorSavings > 0) {
        memory.seed("characters", [
          {
            _id: new ObjectId(),
            currencyBalances: {
              savings: { USD: depositorSavings },
              savingsHolder: { USD: corpId.toString() },
            },
          },
        ]);
      }
      return { memory, corpId };
    }

    it("refunds the bank's whole cash balance when there is no deposit book", async () => {
      const cashReserves = 12_000_000;
      const { memory, corpId } = makeRevokeWorld({
        type: "retail",
        status: "active",
        currency: "USD",
        charteredTurn: 10,
        postedCapital: 10_000_000,
        cashReserves,
        depositOffset: 0,
        lendingOffset: 0,
      });

      const { revokeCharter } = await importCharter();
      const result = await revokeCharter(memory as unknown as Db, corpId, "regulatory action");
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      // The whole cash balance, not just what was posted: retained earnings are
      // the owner's too, and stranding them would destroy them.
      expect(result.refundedCapital).toBe(cashReserves);

      const corp = memory.collection("corporations").docs[0] as {
        liquidCapital: number;
        bankCharter: Record<string, unknown>;
      };
      expect(corp.bankCharter.status).toBe("revoked");
      expect(corp.bankCharter.revokedReason).toBe("regulatory action");
      expect(corp.liquidCapital).toBe(17_000_000);
      expect(corp.bankCharter.cashReserves).toBe(0);

      const history = memory.collection("bankCharterHistory").docs as {
        reason: string;
        charter: { status: string };
      }[];
      expect(history).toHaveLength(1);
      expect(history[0].reason).toBe("revoked");
      expect(history[0].charter.status).toBe("revoked");
    });

    it("pays the household deposit book back before the owner sees anything", async () => {
      const { memory, corpId } = makeRevokeWorld(
        {
          type: "retail",
          status: "active",
          currency: "USD",
          charteredTurn: 10,
          postedCapital: 10_000_000,
          cashReserves: 12_000_000,
          npcDeposits: 9_000_000,
          totalDeposits: 10_000,
          depositOffset: 0,
          lendingOffset: 0,
        },
        2_000_000
      );

      const { revokeCharter } = await importCharter();
      const result = await revokeCharter(memory as unknown as Db, corpId, "run risk");
      expect(result.ok).toBe(true);
      if (!result.ok) return;

      // Depositors first: 9M of the 12M goes back to the money supply, and the
      // owner gets the 3M residual. The old rule refunded NOTHING while a
      // deposit book existed and returned the deposits to nobody.
      expect(result.npcDepositsReturned).toBe(9_000_000);
      expect(result.refundedCapital).toBe(3_000_000);

      const cb = memory.collection("centralBanks").docs[0] as { externalBroadMoney: number };
      expect(cb.externalBroadMoney).toBe(109_000_000);

      const corp = memory.collection("corporations").docs[0] as {
        liquidCapital: number;
        bankCharter: Record<string, unknown>;
      };
      expect(corp.liquidCapital).toBe(8_000_000);
      expect(corp.bankCharter.cashReserves).toBe(0);
      expect(corp.bankCharter.npcDeposits).toBe(0);

      // The player's pointer went home and their balance never moved.
      const saver = memory.collection("characters").docs[0] as {
        currencyBalances: { savings: { USD: number }; savingsHolder: { USD: string } };
      };
      expect(saver.currencyBalances.savingsHolder.USD).toBe("centralBank");
      expect(saver.currencyBalances.savings.USD).toBe(2_000_000);
    });
  });
});
