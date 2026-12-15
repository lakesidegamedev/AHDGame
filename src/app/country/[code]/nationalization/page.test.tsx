/** @vitest-environment happy-dom */
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import NationalizationSurfacePage from "./page";

vi.mock("next/navigation", () => ({
  useParams: () => ({ code: "ca" }),
  useRouter: () => ({}),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each([
  [450, "£450"],
  [null, "Unavailable"],
])("renders Treasury cash %s with a separate signed fiscal balance", async (cash, label) => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      url.endsWith("/pending-nationalizations")
        ? Response.json({
            currentTurn: 10,
            treasuryReserve: -900,
            currencyCode: "CAD",
            treasuryCashLocal: cash,
            treasuryCashCurrencyCode: "GBP",
            pending: [],
          })
        : Response.json({ currentTurn: 10, auctions: [] })
    )
  );

  render(<NationalizationSurfacePage />);

  const cashRow = (await screen.findByText("Spendable Treasury cash")).parentElement!;
  const fiscalRow = screen.getByText("Signed fiscal balance").parentElement!;
  expect(within(cashRow).getByText(label)).toBeTruthy();
  expect(within(fiscalRow).getByText("-£900")).toBeTruthy();
  expect(within(fiscalRow).getByText("national debt")).toBeTruthy();
});
