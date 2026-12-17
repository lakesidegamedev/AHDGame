import { describe, expect, it } from "vitest";
import { japanCourtCaseId, japanCourtVerdict } from "./rules";

describe("Japan Supreme Court", () => {
  it("keeps orders and laws on distinct review dockets", () => {
    expect(japanCourtCaseId("order", "123")).not.toBe(japanCourtCaseId("law", "123"));
  });

  it("requires a nine-seat quorum and a majority of votes cast to vacate", () => {
    expect(japanCourtVerdict([...Array(8).fill("vacate"), ...Array(7).fill(null)])).toEqual({
      judgment: "no-quorum",
      vacate: 8,
      uphold: 0,
      absent: 7,
    });
    expect(
      japanCourtVerdict([
        ...Array(5).fill("vacate"),
        ...Array(5).fill("uphold"),
        ...Array(5).fill(null),
      ]).judgment
    ).toBe("upheld");
    expect(
      japanCourtVerdict([
        ...Array(5).fill("vacate"),
        ...Array(4).fill("uphold"),
        ...Array(6).fill(null),
      ]).judgment
    ).toBe("vacated");
  });
});
