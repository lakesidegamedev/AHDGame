import { describe, it, expect } from "vitest";
import { isNppOwned } from "./nppOwned";

const SYSTEM_USER_ID = "000000000000000000000000";

describe("isNppOwned", () => {
  it("counts an autonomous NPP corp as NPP", () => {
    expect(isNppOwned({ ceoType: "npp" })).toBe(true);
  });

  it("counts a character-run corp as player-owned", () => {
    expect(isNppOwned({ ceoType: "character" })).toBe(false);
  });

  it("counts an imperial-run corp as player-owned", () => {
    expect(isNppOwned({ ceoType: "imperial" })).toBe(false);
  });

  it("treats a missing ceoType as player-owned", () => {
    // The field defaults to "character" and predates NPP corps entirely, so every
    // legacy corp lacks it. Reading absent as NPP would sweep the whole back
    // catalogue of player companies into the background arc.
    expect(isNppOwned({})).toBe(false);
    expect(isNppOwned({ ceoType: null })).toBe(false);
  });

  it("keeps a caretaker-run corp with the players, not the NPP field", () => {
    // NPP-autonomy V2.1: the brain drives it via ceoType "npp", but userId stays
    // the appointing owner, so it is a player's corp being minded. Folding it
    // into the NPP arc would tell its owner their own company had vanished into
    // the background.
    expect(isNppOwned({ ceoType: "npp", caretakerCeo: { ceoId: "x" } })).toBe(false);
  });

  it("keeps a corp with an AUTOMATIC vacancy caretaker with the players too", () => {
    // #814 added `appointmentSource`, splitting an owner-chosen caretaker from one
    // the turn loop installs on a vacant corp. Neither changes the answer, and the
    // reason is load-bearing: the vacancy installer only writes `caretakerCeo` for
    // a corp that still has a real owner behind it (`hasHumanOwner`), so its
    // presence still means exactly "a real player is behind this corp".
    expect(
      isNppOwned({
        ceoType: "npp",
        caretakerCeo: { underlyingUserId: "u1", appointedTurn: 5, appointmentSource: "vacancy" },
      })
    ).toBe(false);
    expect(
      isNppOwned({
        ceoType: "npp",
        caretakerCeo: { underlyingUserId: "u1", appointedTurn: 5, appointmentSource: "owner" },
      })
    ).toBe(false);
  });

  it("ignores a caretaker stash left behind on an ownerless corp", () => {
    // #1995: an ownerless corp stores the SYSTEM_USER_ID sentinel and the vacancy
    // installer once read that as an owner, leaving a bogus stash. There is no
    // player behind it to reclaim the seat, so it belongs in the NPP field — and
    // every consumer of this predicate (defence contracts, tech baselines,
    // government bids, off-type handover, succession) must agree with the label.
    expect(
      isNppOwned({
        ceoType: "npp",
        caretakerCeo: {
          underlyingUserId: SYSTEM_USER_ID,
          appointedTurn: 495,
          appointmentSource: "vacancy",
          mandate: "active",
        },
      })
    ).toBe(true);
  });

  it("counts a vacant corp with no owner behind it as NPP field", () => {
    // The other side of that guard: no underlying user means no caretaker block is
    // written, so the corp is a plain autonomous NPP and belongs in the arc.
    expect(isNppOwned({ ceoType: "npp", caretakerCeo: undefined })).toBe(true);
  });

  it("is false for a missing corp rather than guessing NPP", () => {
    // An unresolved rival is shown as a real competitor. Guessing the other way
    // would silently hide someone from the market panel.
    expect(isNppOwned(null)).toBe(false);
    expect(isNppOwned(undefined)).toBe(false);
  });
});
