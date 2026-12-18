import { describe, expect, it } from "vitest";
import { sortableColumnClass } from "./tableColumns";

describe("sortableColumnClass", () => {
  it("always shows the active sort column", () => {
    expect(sortableColumnClass(true, "sm")).toBe("");
    expect(sortableColumnClass(true, "md")).toBe("");
    expect(sortableColumnClass(true, "lg")).toBe("");
    expect(sortableColumnClass(true, "xl")).toBe("");
  });

  it("keeps the responsive hide class for inactive columns", () => {
    expect(sortableColumnClass(false, "sm")).toBe("hidden sm:table-cell");
    expect(sortableColumnClass(false, "md")).toBe("hidden md:table-cell");
    expect(sortableColumnClass(false, "lg")).toBe("hidden lg:table-cell");
    expect(sortableColumnClass(false, "xl")).toBe("hidden xl:table-cell");
  });
});
