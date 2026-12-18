import { beforeEach, describe, expect, it, vi } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import {
  resolveCountryEventDeciderCharacterId,
  resolveWorldEventPositionId,
} from "./officeRouting";

vi.mock("@/lib/api/headOfGovernment", () => ({
  getHeadOfGovernmentCharacterId: vi.fn(),
}));

describe("world event office routing", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("maps responsible portfolios across countries and returns null for executive", () => {
    expect(resolveWorldEventPositionId("US", "executive")).toBeNull();
    expect(resolveWorldEventPositionId("US", "foreign")).toBe("secretary_of_state");
    expect(resolveWorldEventPositionId("UK", "foreign")).toBe("foreign_secretary");
    expect(resolveWorldEventPositionId("UK", "finance")).toBe("chancellor");
    expect(resolveWorldEventPositionId("UK", "health")).toBe("health_secretary");
    expect(resolveWorldEventPositionId("US", "energy")).toBe("secretary_of_energy");
    expect(resolveWorldEventPositionId("RU", "defense")).toBe("minister_of_defence");
  });

  it("routes a minister-owned event to the seated human minister", async () => {
    const memory = createInMemoryDb();
    const ministerId = new ObjectId();
    const pmId = new ObjectId();
    memory.seed("cabinetMembers", [
      { countryId: "UK", positionId: "health_secretary", characterId: ministerId },
    ]);
    const { getHeadOfGovernmentCharacterId } = await import("@/lib/api/headOfGovernment");
    vi.mocked(getHeadOfGovernmentCharacterId).mockResolvedValue(pmId);

    const resolved = await resolveCountryEventDeciderCharacterId(
      memory as unknown as Db,
      "UK",
      "health"
    );
    expect(resolved?.equals(ministerId)).toBe(true);
    expect(getHeadOfGovernmentCharacterId).not.toHaveBeenCalled();
  });

  it("falls back to the head of government when the cabinet seat is vacant or held by an NPP", async () => {
    const memory = createInMemoryDb();
    const pmId = new ObjectId();
    memory.seed("cabinetMembers", [
      { countryId: "US", positionId: "secretary_of_state", characterId: null, isNPP: true },
    ]);
    const { getHeadOfGovernmentCharacterId } = await import("@/lib/api/headOfGovernment");
    vi.mocked(getHeadOfGovernmentCharacterId).mockResolvedValue(pmId);

    const resolved = await resolveCountryEventDeciderCharacterId(
      memory as unknown as Db,
      "US",
      "foreign"
    );
    expect(resolved?.equals(pmId)).toBe(true);

    const financeVacant = await resolveCountryEventDeciderCharacterId(
      memory as unknown as Db,
      "US",
      "finance"
    );
    expect(financeVacant?.equals(pmId)).toBe(true);
  });
});
