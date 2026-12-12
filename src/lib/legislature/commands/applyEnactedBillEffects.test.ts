import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";

const applyLegislationEffect = vi.fn();
const onBillEnacted = vi.fn().mockResolvedValue(undefined);
const { enactSupplyBill } = vi.hoisted(() => ({ enactSupplyBill: vi.fn() }));
vi.mock("@/lib/appropriations/service", () => ({ enactSupplyBill }));

vi.mock("@/lib/legislationEffects", () => ({ applyLegislationEffect }));
vi.mock("@/lib/billEnactment", () => ({ onBillEnacted }));

const { applyEnactedBillEffects } = await import("./applyEnactedBillEffects");

describe("applyEnactedBillEffects", () => {
  const db = {} as never;
  const bill = {
    _id: new ObjectId(),
    title: "Test Act",
    countryId: "US",
    stateId: "federal",
    provisions: [],
  } as never;

  beforeEach(() => {
    vi.clearAllMocks();
    onBillEnacted.mockResolvedValue(undefined);
  });

  it("reuses the legislation-type catalog loaded by legacy effects", async () => {
    const legislationTypes = new Map([["policy", { _id: "policy" }]]);
    applyLegislationEffect.mockResolvedValue(legislationTypes);

    await applyEnactedBillEffects(db, bill, 12, { effect: "effect", enactment: "enactment" });

    expect(onBillEnacted).toHaveBeenCalledWith(db, bill, 12, legislationTypes);
  });

  it.each([
    ["federal", "bills", { countryId: "US" }, "alreadyEnacted", "enacted"],
    ["PA", "stateBills", { countryId: "US", stateId: "PA" }, "ineligible", "ineligible"],
  ] as const)(
    "records the supply outcome for %s in the enactment transaction",
    async (stateId, table, scope, outcome, expected) => {
      const updateOne = vi.fn().mockResolvedValue({ matchedCount: 1 });
      const tx = { collection: vi.fn().mockReturnValue({ updateOne }) };
      const plan = { periodStart: 1, kind: "annual" as const, lines: [] };
      const id = new ObjectId();
      enactSupplyBill.mockResolvedValue(outcome);
      applyLegislationEffect.mockResolvedValue(new Map());
      await applyEnactedBillEffects(
        tx as never,
        {
          _id: id,
          countryId: "US",
          stateId,
          title: "Supply",
          category: "appropriations",
          supplyPlan: plan,
        },
        15,
        { effect: "effect", enactment: "enactment" }
      );
      expect(enactSupplyBill).toHaveBeenCalledWith(tx, scope, 15, id.toString(), plan);
      expect(tx.collection).toHaveBeenCalledWith(table);
      expect(updateOne).toHaveBeenCalledWith({ _id: id }, { $set: { supplyOutcome: expected } });
    }
  );

  it("rejects a failed first layer so enactment rolls back", async () => {
    applyLegislationEffect.mockRejectedValue(new Error("effect failed"));
    await expect(
      applyEnactedBillEffects(db, bill, 12, { effect: "effect", enactment: "enactment" })
    ).rejects.toThrow("effect failed");
    expect(onBillEnacted).not.toHaveBeenCalled();
  });

  it("rejects a failed enactment hook so the first layer rolls back too", async () => {
    applyLegislationEffect.mockResolvedValue(new Map());
    onBillEnacted.mockRejectedValue(new Error("enactment failed"));
    await expect(
      applyEnactedBillEffects(db, bill, 12, { effect: "effect", enactment: "enactment" })
    ).rejects.toThrow("enactment failed");
  });
});
