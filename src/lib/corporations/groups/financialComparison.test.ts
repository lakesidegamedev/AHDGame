import { describe, it, expect, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { BOND_UNIT_FACE_VALUE } from "@/lib/db/types/bond";
import { loadGroupBondSummaries } from "./financialComparison";
vi.mock("@/lib/currency/corporationCapital", () => ({
  loadValuationFxRates: vi.fn(async () => new Map([["GBP", 2]])),
}));
import { loadValuationFxRates } from "@/lib/currency/corporationCapital";
describe("Group debt loading", () => {
  it("performs one projected batch read for all authorized corporations and excludes self-held units from net payoff", async () => {
    const a = new ObjectId(),
      b = new ObjectId(),
      other = new ObjectId();
    const find = vi.fn(() => ({
      toArray: async () => [
        {
          corporationId: a,
          totalIssued: 4 * BOND_UNIT_FACE_VALUE,
          currencyCode: "GBP",
          holders: [
            { corporationId: a, units: 1 },
            { corporationId: other, units: 3 },
          ],
        },
      ],
    }));
    const collection = vi.fn(() => ({ find }));
    expect(await loadGroupBondSummaries({ collection } as unknown as Db, [a, b])).toEqual(
      new Map([
        [
          a.toString(),
          {
            debtAnchor: (4 * BOND_UNIT_FACE_VALUE) / 2,
            bondCount: 1,
            netPayoffAnchor: (3 * BOND_UNIT_FACE_VALUE) / 2,
          },
        ],
        [b.toString(), { debtAnchor: 0, bondCount: 0, netPayoffAnchor: 0 }],
      ])
    );
    expect(collection).toHaveBeenCalledTimes(1);
    expect(find).toHaveBeenCalledWith(
      { corporationId: { $in: [a, b] }, matured: false },
      {
        projection: { corporationId: 1, totalIssued: 1, currencyCode: 1, countryId: 1, holders: 1 },
      }
    );
  });
  it("does no debt or FX reads when no private corporation is visible", async () => {
    vi.mocked(loadValuationFxRates).mockClear();
    const collection = vi.fn();
    expect(await loadGroupBondSummaries({ collection } as unknown as Db, [])).toEqual(new Map());
    expect(collection).not.toHaveBeenCalled();
    expect(loadValuationFxRates).not.toHaveBeenCalled();
  });
});
