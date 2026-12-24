import { describe, expect, it } from "vitest";
import { shouldShowBoardOfDirectors } from "./visibility";

describe("shouldShowBoardOfDirectors", () => {
  it("hides Board of Directors chrome for 100%-private single-owner corporations", () => {
    expect(
      shouldShowBoardOfDirectors({
        isPrivate: true,
        publicFloat: 0,
        shareholders: [{ shares: 100_000 }],
      })
    ).toBe(false);
    expect(
      shouldShowBoardOfDirectors({
        isPrivate: true,
        publicFloat: 0,
        shareholders: [{ shares: 100_000 }, { shares: 0 }],
      })
    ).toBe(false);
  });

  it("hides Board of Directors chrome for national corporations", () => {
    expect(
      shouldShowBoardOfDirectors({
        isPrivate: false,
        countryOwnerId: "US",
        shareholders: [{ shares: 100 }, { shares: 100 }],
      })
    ).toBe(false);
  });

  it("keeps Board of Directors chrome for public corporations", () => {
    expect(
      shouldShowBoardOfDirectors({
        isPrivate: false,
        publicFloat: 0,
        shareholders: [{ shares: 100_000 }],
      })
    ).toBe(true);
  });

  it("keeps Board of Directors chrome for multi-shareholder private corporations", () => {
    expect(
      shouldShowBoardOfDirectors({
        isPrivate: true,
        publicFloat: 0,
        shareholders: [{ shares: 60_000 }, { shares: 40_000 }],
      })
    ).toBe(true);
  });
});
