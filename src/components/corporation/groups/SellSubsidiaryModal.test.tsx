/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import enMessages from "../../../../messages/en/corporations.json";
import deMessages from "../../../../messages/de/corporations.json";
import { SellSubsidiaryModal } from "./SellSubsidiaryModal";
import type { GroupManagementView } from "./useGroupManagement";

vi.mock("@/contexts/CurrencyContext", () => ({
  useCurrency: () => ({
    formatAmount: (n: number) => `$${Math.round(n).toLocaleString("en-US")}`,
    toInternalFrom: (n: number) => n,
  }),
}));

const data = {
  rootId: "parent-1",
  parentCurrencyCode: "USD",
  parentCountryId: "US",
  currentTurn: 200,
  pendingTransitions: [],
  members: [
    { id: "parent-1", name: "Parent Corp", isRoot: true, isFormalized: false },
    {
      id: "sub-1",
      name: "Sub Energy",
      isRoot: false,
      isFormalized: true,
      parentEquityPct: 75,
      parentControl: { corporationId: "parent-1", votingPercent: 75 },
    },
  ],
} as unknown as GroupManagementView;

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    const json = (body: unknown, ok = true) => Promise.resolve({ ok, json: async () => body });
    if (url.includes("/deals?quoteTarget=sub-1")) {
      return json({
        targetId: "sub-1",
        targetName: "Sub Energy",
        valuationAnchor: 1_200_000,
        minimumPriceAnchor: 800_000,
      });
    }
    if (url.startsWith("/api/corporations/buyer-search")) {
      return json({
        results: [{ id: "buyer-1", name: "Acme Holdings", ticker: "ACME", countryId: "US" }],
      });
    }
    if (url === "/api/corporations/parent-1/deals" && init?.method === "POST") {
      return json({ ok: true, offerId: "offer-1" });
    }
    return json({}, false);
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

describe("SellSubsidiaryModal", () => {
  it("shows reconciled proceeds, enforces the net-asset floor, and posts sell_subsidiary", async () => {
    const onClose = vi.fn();
    const onCreated = vi.fn().mockResolvedValue(undefined);

    render(
      <NextIntlClientProvider locale="en" timeZone="UTC" messages={enMessages}>
        <SellSubsidiaryModal
          data={data}
          initialTargetId="sub-1"
          busy={false}
          onClose={onClose}
          onCreated={onCreated}
        />
      </NextIntlClientProvider>
    );

    expect(await screen.findByText("$800,000")).toBeTruthy();

    // Search player-run buyers only
    fireEvent.change(screen.getByLabelText("Buyer corporation"), { target: { value: "Ac" } });
    fireEvent.click(await screen.findByRole("button", { name: /Acme Holdings/ }));
    const searchCall = fetchMock.mock.calls.find(([url]) =>
      String(url).startsWith("/api/corporations/buyer-search")
    );
    expect(String(searchCall?.[0])).toContain("playerOnly=true");
    expect(String(searchCall?.[0])).toContain("excludeSubsidiaries=true");

    // Below net-asset floor blocks submission
    fireEvent.change(screen.getByLabelText("Asking price"), { target: { value: "500000" } });
    expect(screen.getByRole("alert").textContent).toMatch(/\$800,000/);
    expect(
      (screen.getByRole("button", { name: "Send sale offer" }) as HTMLButtonElement).disabled
    ).toBe(true);

    // Valid asking price reconciles parent proceeds (75%) + minority (25%) = total
    fireEvent.change(screen.getByLabelText("Asking price"), { target: { value: "1000000" } });
    expect(screen.getByText("$750,000")).toBeTruthy();
    expect(screen.getByText("$250,000")).toBeTruthy();
    expect(screen.getByText("$1,000,000")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Send sale offer" }));
    await waitFor(() => {
      const post = fetchMock.mock.calls.find(([, init]) => init?.method === "POST");
      expect(post).toBeTruthy();
      expect(JSON.parse(post![1].body as string)).toEqual({
        action: "sell_subsidiary",
        targetCorporationId: "sub-1",
        buyerCorporationId: "buyer-1",
        priceAnchor: 1_000_000,
      });
    });
    expect(onCreated).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("renders translated German copy when the de locale is active", async () => {
    render(
      <NextIntlClientProvider locale="de" timeZone="UTC" messages={deMessages}>
        <SellSubsidiaryModal
          data={data}
          initialTargetId="sub-1"
          busy={false}
          onClose={vi.fn()}
          onCreated={vi.fn().mockResolvedValue(undefined)}
        />
      </NextIntlClientProvider>
    );
    expect(screen.getByText("Tochtergesellschaft verkaufen")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Verkaufsangebot senden" })).toBeTruthy();
    expect(await screen.findByText("$800,000")).toBeTruthy();
  });
});
