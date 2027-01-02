import { describe, expect, it } from "vitest";
import { chooseNppChallenge } from "./nppChallenge";

const order = {
  orderId: "o",
  stateId: "CA",
  issuerParty: "1",
  axis: "economic" as const,
  targetLean: -2,
};
const parties = new Map([
  ["1", { economic: -2, social: 0 }],
  ["2", { economic: 1, social: 0 }],
  ["3", { economic: 4, social: 0 }],
]);

describe("chooseNppChallenge", () => {
  it("sends the governor whose party is most opposed", () => {
    const governors = [
      { nppId: "a", stateId: "TX", party: "2" },
      { nppId: "b", stateId: "FL", party: "3" },
    ];
    expect(chooseNppChallenge([order], governors, parties)).toEqual({ orderId: "o", nppId: "b" });
  });

  it("stays out of court for its own party, its own state and measures it likes", () => {
    const governors = [
      { nppId: "a", stateId: "TX", party: "1" },
      { nppId: "b", stateId: "CA", party: "3" },
    ];
    expect(chooseNppChallenge([order], governors, parties)).toBeNull();
    expect(
      chooseNppChallenge(
        [{ ...order, targetLean: 2 }],
        [{ nppId: "c", stateId: "FL", party: "3" }],
        parties
      )
    ).toBeNull();
  });
});
