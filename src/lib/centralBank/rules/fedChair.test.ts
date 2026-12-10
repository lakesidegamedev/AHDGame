import { expect, it } from "vitest";
import {
  chairSeatEligibleForConfirmedNomination,
  isFedChairNomination,
  sameChairAppointment,
} from "./fedChair";

it("classifies either way to select the chair as a US chair appointment", () => {
  expect(isFedChairNomination({ countryId: "US", seatIsChair: true })).toBe(true);
  expect(isFedChairNomination({ countryId: "US", seatIsChair: false, makeChair: true })).toBe(true);
  expect(isFedChairNomination({ countryId: "US", seatIsChair: false })).toBe(false);
  expect(isFedChairNomination({ countryId: "UK", seatIsChair: true })).toBe(false);
});

it("rejects replacement or a later reappointment, including a vacant chair", () => {
  const expected = { seatId: "seat-1", occupantId: "first", appointedAtTurn: 10 };
  expect(sameChairAppointment(expected, expected)).toBe(true);
  expect(sameChairAppointment(expected, { ...expected, appointedAtTurn: 20 })).toBe(false);
  expect(sameChairAppointment(expected, { ...expected, occupantId: null })).toBe(false);
  expect(
    sameChairAppointment({ ...expected, occupantId: null }, { ...expected, occupantId: null })
  ).toBe(true);
});

it("allows a pre-expiry chair nomination to complete if the incumbent naturally vacates, but rejects a different chair", () => {
  const expected = { seatId: "seat-1", occupantId: "incumbent", appointedAtTurn: 100 };
  expect(chairSeatEligibleForConfirmedNomination(expected, expected)).toBe(true);
  expect(
    chairSeatEligibleForConfirmedNomination(expected, {
      seatId: "seat-1",
      occupantId: null,
      appointedAtTurn: 292,
    })
  ).toBe(true);
  expect(
    chairSeatEligibleForConfirmedNomination(expected, {
      seatId: "seat-1",
      occupantId: "interloper",
      appointedAtTurn: 293,
    })
  ).toBe(false);
  expect(
    chairSeatEligibleForConfirmedNomination(
      { seatId: "seat-1", occupantId: null, appointedAtTurn: null },
      { seatId: "seat-1", occupantId: "interloper", appointedAtTurn: 11 }
    )
  ).toBe(false);
});
