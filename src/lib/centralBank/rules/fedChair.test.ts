import { expect, it } from "vitest";
import { isFedChairNomination, sameChairAppointment } from "./fedChair";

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
