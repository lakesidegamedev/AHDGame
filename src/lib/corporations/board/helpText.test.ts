import { describe, expect, it } from "vitest";
import { BOARD_HELP, BOARD_OVERVIEW_POINTS, boardHelp } from "./helpText";

describe("board help copy", () => {
  it("explains every board section", () => {
    for (const [key, text] of Object.entries(BOARD_HELP)) {
      expect(text.length, `${key} is too short`).toBeGreaterThan(40);
      expect(text.length, `${key} is too long`).toBeLessThan(400);
    }
  });

  it("uses no dash characters in player facing copy", () => {
    for (const text of [...Object.values(BOARD_HELP), ...BOARD_OVERVIEW_POINTS]) {
      expect(text).not.toMatch(/[\u2013\u2014]/);
    }
  });

  it("gives the overview card between two and four points", () => {
    expect(BOARD_OVERVIEW_POINTS.length).toBeGreaterThanOrEqual(2);
    expect(BOARD_OVERVIEW_POINTS.length).toBeLessThanOrEqual(4);
  });

  it("returns the copy for a key", () => {
    expect(boardHelp("elections")).toBe(BOARD_HELP.elections);
  });
});
