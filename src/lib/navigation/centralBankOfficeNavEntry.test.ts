import { describe, expect, it } from "vitest";
import { ObjectId } from "mongodb";
import {
  centralBankOfficeLabelKey,
  resolveCentralBankOfficeNavEntry,
} from "./centralBankOfficeNavEntry";

describe("resolveCentralBankOfficeNavEntry", () => {
  it("resolves a US Fed Chair to /centralbank/usd with Federal Reserve label", () => {
    const chairId = new ObjectId();
    const entry = resolveCentralBankOfficeNavEntry(
      {
        countryId: "US",
        chairCharacterId: chairId,
        chairMode: "character",
        fomcBoard: [{ isChair: true, occupantType: "player", characterId: chairId }],
      },
      chairId
    );
    expect(entry).toEqual({
      countryCode: "us",
      role: "chair",
      href: "/centralbank/usd",
    });
    expect(centralBankOfficeLabelKey(entry!)).toBe("menus.nation.federalReserve");
  });

  it("resolves a US FOMC Governor to /centralbank/usd?tab=committee with FOMC label", () => {
    const chairId = new ObjectId();
    const govId = new ObjectId();
    const entry = resolveCentralBankOfficeNavEntry(
      {
        countryId: "US",
        chairCharacterId: chairId,
        chairMode: "character",
        fomcBoard: [
          { isChair: true, occupantType: "player", characterId: chairId },
          { isChair: false, occupantType: "player", characterId: govId },
        ],
      },
      govId
    );
    expect(entry).toEqual({
      countryCode: "us",
      role: "governor",
      href: "/centralbank/usd?tab=committee",
    });
    expect(centralBankOfficeLabelKey(entry!)).toBe("menus.nation.federalReserveFomc");
  });

  it("resolves non-US central bank chairs and ignores NPP chairs or unrelated characters", () => {
    const chairId = new ObjectId();
    const otherId = new ObjectId();

    const ukChair = resolveCentralBankOfficeNavEntry(
      { countryId: "UK", chairCharacterId: chairId, chairMode: "character" },
      chairId
    );
    expect(ukChair).toEqual({
      countryCode: "uk",
      role: "chair",
      href: "/centralbank/gbp",
    });
    expect(centralBankOfficeLabelKey(ukChair!)).toBe("menus.nation.centralBankSeat");

    expect(
      resolveCentralBankOfficeNavEntry(
        { countryId: "US", chairCharacterId: chairId, chairMode: "npp" },
        chairId
      )
    ).toBeNull();
    expect(
      resolveCentralBankOfficeNavEntry(
        { countryId: "US", chairCharacterId: chairId, chairMode: "character" },
        otherId
      )
    ).toBeNull();
    expect(resolveCentralBankOfficeNavEntry(null, chairId)).toBeNull();
  });
});
