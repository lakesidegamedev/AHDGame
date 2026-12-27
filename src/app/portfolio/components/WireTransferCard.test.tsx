// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { WireTransferCard } from "./WireTransferCard";

vi.mock("@/contexts/CurrencyContext", () => ({ useCurrency: () => ({ formatAmount: String }) }));
vi.mock("@/contexts/ToastContext", () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock("@/lib/observability/actionBreadcrumb", () => ({ trackAction: vi.fn() }));
vi.mock("@/components/PlayerSelector", () => ({
  PlayerSelector: ({
    onSelect,
  }: {
    onSelect: (recipient: { id: string; name: string }) => void;
  }) => (
    <button onClick={() => onSelect({ id: "recipient", name: "Synthetic recipient" })}>
      Select recipient
    </button>
  ),
}));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it.each(["-5", "1.5", "1e6", "9007199254740992"])(
  "does not submit a rewritten wire amount %s",
  async (raw) => {
    const request = vi.spyOn(globalThis, "fetch");
    render(
      <WireTransferCard
        cashOnHand={10000}
        myCharacterId="sender"
        countryId="US"
        onSuccess={() => {}}
      />
    );
    fireEvent.click(screen.getByText("Select recipient"));
    const input = screen.getByPlaceholderText("0");
    fireEvent.change(input, { target: { value: raw } });
    fireEvent.click(screen.getByRole("button", { name: "Send wire" }));
    expect(input).toHaveProperty("value", raw);
    expect(screen.getByText("Enter a whole-number amount greater than zero.")).toBeTruthy();
    expect(request).not.toHaveBeenCalled();
  }
);

it("defaults the wire currency to a funded foreign balance when home cash is empty", () => {
  render(
    <WireTransferCard
      cashOnHand={2500000}
      myCharacterId="sender"
      countryId="GB"
      personalBalances={{ GBP: 0, USD: 2500000 }}
      homeCurrency="GBP"
      onSuccess={() => {}}
    />
  );

  expect(screen.getByRole("radio", { name: "USD $2,500,000" }).getAttribute("aria-checked")).toBe(
    "true"
  );
  expect(
    screen.getByText(
      "Wires keep the currency you select. For cross-border transfers, the recipient gets that currency and can convert it in Forex."
    )
  ).toBeTruthy();
});

it("explains when the selected home currency has no cash but another currency is funded", () => {
  render(
    <WireTransferCard
      cashOnHand={2500000}
      myCharacterId="sender"
      countryId="GB"
      personalBalances={{ GBP: 0, USD: 2500000 }}
      homeCurrency="GBP"
      onSuccess={() => {}}
    />
  );

  fireEvent.click(screen.getByRole("radio", { name: "GBP Home £0" }));

  expect(
    screen.getByText(
      (content, element) =>
        element?.tagName === "P" &&
        element.textContent ===
          "No GBP cash is available. You hold $2,500,000 USD. Select that currency to wire it, or convert it in Forex first."
    )
  ).toBeTruthy();
});
