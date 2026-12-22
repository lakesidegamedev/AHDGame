import { describe, expect, it } from "vitest";
import { serverSeason } from "./seasons";

describe("serverSeason", () => {
  it("enables winter inside the real-world holiday window", () => {
    expect(serverSeason(new Date("2026-12-22T12:00:00Z"))).toEqual({
      active: true,
      id: "winter",
      label: "Winter",
    });
  });

  it("turns effects off outside the window", () => {
    expect(serverSeason(new Date("2027-03-15T12:00:00Z"))).toEqual({
      active: false,
      id: null,
      label: null,
    });
  });
});
