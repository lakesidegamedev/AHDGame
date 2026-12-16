import { expect, it, vi } from "vitest";
import { cabinetDirectivesCollection } from "./cabinetDirectives";

it("opens cabinet directives on the supplied database", () => {
  const collection = vi.fn().mockReturnValue({ name: "cabinetDirectives" });
  expect(cabinetDirectivesCollection({ collection })).toEqual({ name: "cabinetDirectives" });
  expect(collection).toHaveBeenCalledExactlyOnceWith("cabinetDirectives");
});
