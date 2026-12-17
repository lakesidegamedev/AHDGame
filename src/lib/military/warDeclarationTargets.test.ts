import { describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { getAllCountryAccess } from "@/lib/countryAccess";
import { listWarDeclarationTargets } from "./warDeclarationTargets";

vi.mock("@/lib/countryAccess", () => ({ getAllCountryAccess: vi.fn() }));

describe("runtime war declaration targets", () => {
  it("includes registered economy-only countries with mapped regions", async () => {
    const memory = createInMemoryDb();
    memory.seed("states", [
      { _id: "CA", countryId: "US" },
      { _id: "IDF", countryId: "FR" },
      { _id: "CAT", countryId: "ES" },
    ]);
    vi.mocked(getAllCountryAccess).mockResolvedValue({
      US: { registered: true, econOnly: false },
      FR: { registered: true, econOnly: true },
      ES: { registered: false, econOnly: false },
      AT: { registered: true, econOnly: true },
    } as never);
    expect(await listWarDeclarationTargets(memory as unknown as Db)).toEqual([
      { countryId: "US", economyOnly: false },
      { countryId: "FR", economyOnly: true },
    ]);
  });
});
