/** @vitest-environment happy-dom */
import { beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import SupplyAgreementsSection from "./SupplyAgreementsSection";
import messages from "../../../messages/en/corporations.json";

vi.mock("@/contexts/ToastContext", () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      json: async () => ({ agreements: [] }),
    }))
  );
});

it("opens the proposal beside its button and closes it without rendering the removed offer board", async () => {
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <SupplyAgreementsSection corpId="buyer" />
    </NextIntlClientProvider>
  );
  const button = await screen.findByRole("button", { name: "Propose agreement" });
  expect(
    screen.getByText(/Send direct supply contract requests from the CEO Office desk/)
  ).toBeTruthy();
  fireEvent.click(button);
  const form = document.getElementById("supply-proposal-buyer");
  expect(form).not.toBeNull();
  expect(button.parentElement?.nextElementSibling).toBe(form);
  expect(button.getAttribute("aria-expanded")).toBe("true");
  expect(button.getAttribute("aria-controls")).toBe(form?.id);
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(document.getElementById("supply-proposal-buyer")).toBeNull();
  expect(button.getAttribute("aria-expanded")).toBe("false");
});

it("displays the current offer and submits its revision when accepted", async () => {
  const agreement = {
    _id: "agreement",
    supplierCorpId: "supplier",
    buyerCorpId: "buyer",
    commodity: "steel",
    status: "pending",
    proposedByCorpId: "supplier",
    volumeCap: 100,
    pricePremium: 0,
    exclusive: false,
    currentOffer: {
      revision: 3,
      proposedByCorpId: "supplier",
      volumeCap: 250,
      pricePremium: 0.05,
      priceMode: "indexed",
      exclusive: false,
    },
  };
  const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => ({
    ok: true,
    json: async () => (init?.method === "PATCH" ? { success: true } : { agreements: [agreement] }),
  }));
  vi.stubGlobal("fetch", fetchMock);

  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <SupplyAgreementsSection corpId="buyer" />
    </NextIntlClientProvider>
  );

  expect(await screen.findByText("250/day")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Accept" }));
  await waitFor(() =>
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/corporations/buyer/supply-agreements/agreement",
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({ action: "accept", reviewedRevision: 3 }),
      })
    )
  );
});
