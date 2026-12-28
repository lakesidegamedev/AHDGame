import { describe, expect, it } from "vitest";
import {
  SCOTUS_NPP_RENOMINATION_COOLDOWN_TURNS,
  chooseNppNominatingParty,
  isRenominationCoolingDown,
  SCOTUS_PLAYER_NOMINATION_GRACE_TURNS,
  playerNominationDeadlineTurn,
  playerNominationGraceElapsed,
  vacancyReminderDue,
} from "./nppNomination";

describe("chooseNppNominatingParty", () => {
  it("leaves nomination to a player President", () => {
    expect(chooseNppNominatingParty({ kind: "player", party: "democrat" }, [])).toBeNull();
  });

  it("uses the NPP President's own party", () => {
    expect(chooseNppNominatingParty({ kind: "npp", party: "republican" }, [])).toBe("republican");
  });

  it("falls back to the largest Senate party when the presidency is vacant", () => {
    const senate = [
      { party: "democrat", seats: 1 },
      { party: "republican", seats: 1 },
      { party: "republican", seats: 1 },
      { party: undefined, seats: 9 },
    ];
    expect(chooseNppNominatingParty({ kind: "vacant" }, senate)).toBe("republican");
  });

  it("returns null with a vacant presidency and an empty Senate", () => {
    expect(chooseNppNominatingParty({ kind: "vacant" }, [])).toBeNull();
  });
});

describe("isRenominationCoolingDown", () => {
  it("is open when the seat never had a nomination", () => {
    expect(isRenominationCoolingDown(undefined, 100)).toBe(false);
  });

  it("blocks until the cooldown after the last vote closes", () => {
    const ends = 100;
    expect(isRenominationCoolingDown(ends, ends + SCOTUS_NPP_RENOMINATION_COOLDOWN_TURNS - 1)).toBe(
      true
    );
    expect(isRenominationCoolingDown(ends, ends + SCOTUS_NPP_RENOMINATION_COOLDOWN_TURNS)).toBe(
      false
    );
  });
});

describe("vacancy reminders for a player President", () => {
  it("sends the opening notice, then the halfway reminder, each once", () => {
    expect(vacancyReminderDue(100, null, 100)).toBe(1);
    expect(vacancyReminderDue(100, 1, 147)).toBeNull();
    expect(vacancyReminderDue(100, 1, 148)).toBe(2);
    expect(vacancyReminderDue(100, 2, 190)).toBeNull();
    expect(vacancyReminderDue(null, null, 100)).toBeNull();
  });
});

describe("playerNominationDeadlineTurn", () => {
  it("ends the player's window one grace period after the vacancy started", () => {
    expect(playerNominationDeadlineTurn(100)).toBe(100 + SCOTUS_PLAYER_NOMINATION_GRACE_TURNS);
  });
  it("has no deadline before the clock starts", () => {
    expect(playerNominationDeadlineTurn(null)).toBeNull();
    expect(playerNominationDeadlineTurn(undefined)).toBeNull();
  });
});

describe("playerNominationGraceElapsed", () => {
  it("keeps standard multiplayer on the full 96-turn grace window", () => {
    expect(playerNominationGraceElapsed(100, 195)).toBe(false);
    expect(playerNominationGraceElapsed(100, 196)).toBe(true);
  });
  it("allows immediate fallback only when rpMode is explicitly true", () => {
    expect(playerNominationGraceElapsed(100, 100, { rpMode: true })).toBe(true);
    expect(playerNominationGraceElapsed(100, 100, { rpMode: false })).toBe(false);
  });
});
