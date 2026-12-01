import { describe, expect, it, vi } from "vitest";
import type { CollectionSource } from "./source";
import { foreignOperationsRestrictionsCollection } from "./foreignOperationsRestrictions";

describe("foreign operations restrictions repository", () => {
  it("uses the dedicated collection", () => {
    const collection = vi.fn().mockReturnValue({ name: "foreignOperationsRestrictions" });
    const handle = foreignOperationsRestrictionsCollection({
      collection,
    } as unknown as CollectionSource);
    expect(collection).toHaveBeenCalledExactlyOnceWith("foreignOperationsRestrictions");
    expect(handle).toEqual({ name: "foreignOperationsRestrictions" });
  });
});
