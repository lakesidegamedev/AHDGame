import { describe, expect, it } from "vitest";
import { hashToUint32 } from "@/lib/events/substrate/rng";
import { planPartySwitches, type SwitchPerson } from "./switchPlan";

const turn = 100;
const opportunityIds = Array.from({ length: 20000 }, (_, i) => String(i)).filter(
  (id) => hashToUint32(`${id}:${turn}:npp-party-switch`) % 2048 === 0
);
const person = (id: string, changes: Partial<SwitchPerson> = {}): SwitchPerson => ({
  id,
  countryId: "US",
  partyId: "1",
  homeState: "CA",
  loyalty: 20,
  economic: -4,
  social: -4,
  ...changes,
});
const parties = [
  { id: "1", countryId: "US", economic: 4, social: 4 },
  { id: "2", countryId: "US", economic: -3, social: -3 },
  { id: "3", countryId: "US", economic: -4, social: -4 },
  { id: "4", countryId: "UK", economic: -4, social: -4 },
];

describe("planPartySwitches", () => {
  it("chooses a better local party for a low-loyalty NPP and caps moves by country", () => {
    const moves = planPartySwitches(
      opportunityIds.map((id) => person(id)),
      parties,
      (_country, id) => id !== "3",
      turn
    );
    expect(moves).toHaveLength(1);
    expect(moves[0].destination.id).toBe("2");
    expect(moves).toEqual(
      planPartySwitches(
        opportunityIds.map((id) => person(id)),
        parties,
        (_country, id) => id !== "3",
        turn
      )
    );
  });
  it("recruits an unaffiliated NPP only to a close party that has not expelled them", () => {
    const unaffiliated = person(opportunityIds[0], {
      partyId: "",
      loyalty: 90,
      expelledFromParties: ["3"],
    });
    expect(planPartySwitches([unaffiliated], parties, () => true, turn)[0]?.destination.id).toBe(
      "2"
    );
    expect(planPartySwitches([unaffiliated], parties, (_country, id) => id !== "2", turn)).toEqual(
      []
    );
  });
  it("requires low loyalty, real local organization, a closer party and a cooldown", () => {
    const id = opportunityIds[0];
    expect(planPartySwitches([person(id, { loyalty: 31 })], parties, () => true, turn)).toEqual([]);
    expect(
      planPartySwitches([person(id, { lastSwitchTurn: 99 })], parties, () => true, turn)
    ).toEqual([]);
    expect(planPartySwitches([person(id)], parties, () => false, turn)).toEqual([]);
    expect(
      planPartySwitches([person(id, { economic: 4, social: 4 })], parties, () => true, turn)
    ).toEqual([]);
  });
});
