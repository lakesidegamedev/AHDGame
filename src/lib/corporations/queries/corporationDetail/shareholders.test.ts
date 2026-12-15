import { describe, expect, it } from "vitest";
import { ObjectId } from "mongodb";
import type { Corporation, ShareOrder } from "@/lib/db/types/corporation";
import type { ShareListing } from "@/lib/db/types/shareListings";
import { buildShareholderList, type ShareholderContext } from "./shareholders";
import { purchasedHoldingTerms } from "@/lib/corporations/rules/holdingTerms";
describe("holding-term disclosure", () => {
  it("shows ages and basis only to the owning account, including imperial holdings", () => {
    const own = new ObjectId(),
      other = new ObjectId(),
      imperial = new ObjectId();
    const corp = {
      _id: new ObjectId(),
      ceoId: own,
      totalShares: 30,
      publicFloat: 0,
      shareholders: [
        { characterId: own, shares: 10, holdingTerms: purchasedHoldingTerms(10, 3, 10) },
        { characterId: other, shares: 10, holdingTerms: purchasedHoldingTerms(10, 7, 12) },
        {
          imperialCharacterId: imperial,
          shares: 10,
          holdingTerms: purchasedHoldingTerms(10, 5, 10),
        },
      ],
    } as unknown as Corporation;
    const context = {
      isImperialCeo: false,
      ceo: null,
      shareholderNameMap: new Map([
        [own.toHexString(), { name: "Own", userId: "owner" }],
        [other.toHexString(), { name: "Other", userId: "stranger" }],
        [imperial.toHexString(), { name: "Imperial", userId: "owner", isImperial: true }],
      ]),
      corporationShareholderNameMap: new Map(),
      nppShareholderNameMap: new Map(),
      fundShareholderNameMap: new Map(),
      corpBorderMap: new Map(),
    } as unknown as ShareholderContext;
    const input = {
      corporationForControl: corp,
      corporation: corp,
      shareholderCtx: context,
      openListingsForInvariant: [],
      openSellOrdersForInvariant: [],
      totalShares: 30,
      currentTurn: 58,
    };
    const { shareholders: rows } = buildShareholderList({ ...input, viewerUserId: "owner" });
    expect(rows.find((row) => row.characterId === own.toHexString())!.holdingTerms).toEqual({
      longTermShares: 10,
      longTermCostBasisAnchor: 30,
      shortTermLots: [],
    });
    expect(
      rows.find((row) => row.characterId === imperial.toHexString())!.holdingTerms
    ).toBeDefined();
    expect(
      rows.find((row) => row.characterId === other.toHexString())!.holdingTerms
    ).toBeUndefined();
    expect(JSON.stringify(rows)).not.toContain("userId");
    expect(
      buildShareholderList(input).shareholders.every((row) => row.holdingTerms === undefined)
    ).toBe(true);
  });
});

describe("ownership reconciliation", () => {
  it.each([5, -5])("keeps a discrepancy of %s shares separate from holders", (discrepancy) => {
    const corporationId = new ObjectId();
    const ceoId = new ObjectId();
    const parentId = new ObjectId();
    const totalShares = 100 + discrepancy;
    const corporation = {
      _id: corporationId,
      ceoId,
      totalShares,
      publicFloat: 10,
      shareholders: [
        { characterId: ceoId, shares: 35, superShares: 5 },
        { corporationId: parentId, shares: 20 },
        { shares: 5 },
      ],
    } as Corporation;
    const { shareholders, shareOwnership } = buildShareholderList({
      corporation,
      corporationForControl: {
        ...corporation,
        shareholders: [
          corporation.shareholders[0],
          { corporationId: parentId, shares: 35 },
          corporation.shareholders[2],
        ],
      },
      shareholderCtx: {
        isImperialCeo: false,
        isNppCeo: false,
        ceo: null,
        shareholderNameMap: new Map(),
        corporationShareholderNameMap: new Map([
          [parentId.toString(), { name: "Parent", sequentialId: undefined, logoUrl: undefined }],
        ]),
        nppShareholderNameMap: new Map(),
        fundShareholderNameMap: new Map(),
        corpBorderMap: new Map(),
      },
      openListingsForInvariant: [
        { corporationId, status: "open", sharesRemaining: 15, sellerCorporationId: parentId },
      ] as ShareListing[],
      openSellOrdersForInvariant: [
        {
          corporationId,
          status: "open",
          type: "sell",
          sharesRemaining: 15,
          sharesDebitedAtCreation: true,
        },
      ] as ShareOrder[],
      totalShares,
    });

    expect(shareholders).toMatchObject([
      { characterId: ceoId.toString(), shares: 35, superShares: 5 },
      { corporationId: parentId.toString(), shares: 35, registeredShares: 20 },
    ]);
    expect(shareOwnership).toEqual({
      listedShares: 15,
      reservedSellShares: 15,
      unidentifiedShares: 5,
      discrepancy,
    });
    const shown = shareholders.reduce(
      (sum, holder) => sum + (holder.registeredShares ?? holder.shares),
      0
    );
    expect(
      shown +
        (corporation.publicFloat ?? 0) +
        shareOwnership.listedShares +
        shareOwnership.reservedSellShares +
        shareOwnership.unidentifiedShares +
        shareOwnership.discrepancy
    ).toBe(totalShares);
  });
});
