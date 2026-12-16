/** @vitest-environment happy-dom */
import { expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { TreasurySettlement } from "./TreasurySettlement";

it("reconciles operating payments and intervening transfers to live cash", () => {
  render(
    <TreasurySettlement
      sym="$"
      receipt={{
        turn: 5,
        previousClosing: 45,
        opening: 50,
        revenue: 20,
        authorityPaid: 10,
        bondNet: -3,
        financing: 1,
        closing: 58,
      }}
      cash={54}
    />
  );
  expect(
    screen.getByText("Direct transfers before settlement").nextElementSibling?.textContent
  ).toContain("+$5");
  expect(
    screen.getByText("Direct transfers since settlement").nextElementSibling?.textContent
  ).toContain("−$4");
  expect(screen.getByText("Available now").nextElementSibling?.textContent).toContain("$54");
});
