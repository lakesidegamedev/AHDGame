/** @vitest-environment happy-dom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor, act } from "@testing-library/react";
import AdvertisingAgreementsPanel from "./AdvertisingAgreementsPanel";

afterEach(cleanup);
afterEach(() => vi.unstubAllGlobals());

interface Agreement {
  id: string;
  role: "buyer" | "supplier";
  status: string;
  allocationShareBps: number;
  durationTurns?: number;
  lastEffectiveAnchor?: number;
  lastCoveredSpendAnchor?: number;
  lastOverlap?: number;
  counterparty?: { id: string; name: string; ticker?: string };
}

function stubFetch(
  agreements: Agreement[],
  mediaSectorModelCounts = { withModel: 3, withoutModel: 0 }
) {
  const calls: { url: string; method: string; body?: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      calls.push({
        url,
        method,
        body: init?.body ? JSON.parse(init.body as string) : undefined,
      });
      if (method === "GET" && url.endsWith("/suppliers")) {
        return {
          ok: true,
          json: async () => ({
            buyerMarketingPerTurnAnchor: 1000,
            liquidCurrencyCode: null,
            suppliers: [
              {
                id: "supplier-id",
                name: "Media Co",
                ticker: "MED",
                mediaSectorCount: 3,
                stateCount: 2,
                models: ["Newspaper"],
              },
            ],
          }),
        };
      }
      if (method === "GET") {
        return { ok: true, json: async () => ({ agreements, mediaSectorModelCounts }) };
      }
      return { ok: true, json: async () => ({ success: true }) };
    })
  );
  return calls;
}

describe("AdvertisingAgreementsPanel", () => {
  it("inspects agreements with role, share, and last settlement stats", async () => {
    stubFetch([
      {
        id: "ad1",
        role: "buyer",
        status: "active",
        allocationShareBps: 2500,
        lastCoveredSpendAnchor: 130,
        lastOverlap: 0.8,
        counterparty: { id: "supplier", name: "Media Co", ticker: "MED" },
      },
    ]);
    render(<AdvertisingAgreementsPanel corpId="corp1" />);

    expect(await screen.findByText("Media Co")).toBeTruthy();
    expect(screen.getByText("You buy from them")).toBeTruthy();
    expect(screen.getByText("Active")).toBeTruthy();
    expect(screen.getByText("25%")).toBeTruthy();
    expect(screen.getByText("80%")).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Budget covered per turn" })).toBeTruthy();
    expect(document.body.textContent).toMatch(/130/);
  });

  it("lets a buyer pick a media corporation from a list and see a preview", async () => {
    const calls = stubFetch([]);
    render(<AdvertisingAgreementsPanel corpId="corp1" />);
    const picker = (await screen.findByLabelText("Media corporation")) as HTMLSelectElement;
    await waitFor(() => expect(picker.value).toBe("supplier-id"));
    expect(
      screen.getByText(
        "Human-run media corporations and your own media subsidiaries (player or NPP CEO) with an eligible advertising model are listed. Agreements with your own media subsidiaries activate immediately."
      )
    ).toBeTruthy();
    expect(screen.queryByPlaceholderText(/corporation id/i)).toBeNull();
    fireEvent.change(screen.getByLabelText("Share of your marketing budget (%)"), {
      target: { value: "25" },
    });
    fireEvent.change(screen.getByLabelText("Length of agreement (turns)"), {
      target: { value: "12" },
    });
    expect(screen.getByLabelText("Agreement preview").textContent).toMatch(
      /25% of your marketing budget/
    );
    fireEvent.click(screen.getByRole("button", { name: "Propose agreement" }));

    await waitFor(() => expect(calls.some((call) => call.method === "POST")).toBe(true));
    const post = calls.find((call) => call.method === "POST")!;
    expect(post.url).toBe("/api/corporations/corp1/advertising-agreements");
    expect(post.body).toEqual({
      supplierCorpId: "supplier-id",
      allocationShareBps: 2500,
      durationTurns: 12,
    });
    expect(await screen.findByText("Advertising proposal sent")).toBeTruthy();
  });

  it("shows a media corporation its incoming deals instead of the buyer form", async () => {
    stubFetch([
      {
        id: "ad1",
        role: "supplier",
        status: "pending",
        allocationShareBps: 2500,
        counterparty: { id: "buyer", name: "Buyer Co" },
      },
    ]);
    render(<AdvertisingAgreementsPanel corpId="corp1" ownsMediaSector />);
    expect(await screen.findByText("Buyer Co")).toBeTruthy();
    expect(screen.queryByLabelText("Media corporation")).toBeNull();
    expect(screen.queryByRole("button", { name: "Propose agreement" })).toBeNull();
  });

  it("explains how default and unavailable media models affect advertising reach", async () => {
    stubFetch([], { withModel: 0, withoutModel: 4 });
    render(<AdvertisingAgreementsPanel corpId="corp1" ownsMediaSector />);

    expect(
      await screen.findByText(
        "Media sectors using the default count as newspapers for advertising. Unsupported or unavailable selections add no model reach; choose an available model to change the reach."
      )
    ).toBeTruthy();
  });

  it("does not warn that buyers cannot find sectors using the default model", async () => {
    stubFetch([], { withModel: 4, withoutModel: 0 });
    render(<AdvertisingAgreementsPanel corpId="corp1" ownsMediaSector />);

    await screen.findByText("No deals yet. Buyers propose them from their own Operations tab.");
    expect(screen.queryByText(/buyers cannot find you/i)).toBeNull();
  });

  it("accepts a pending agreement as the supplier", async () => {
    const calls = stubFetch([
      {
        id: "ad1",
        role: "supplier",
        status: "pending",
        allocationShareBps: 2500,
        counterparty: { id: "buyer", name: "Buyer Co" },
      },
    ]);
    render(<AdvertisingAgreementsPanel corpId="corp1" ownsMediaSector />);

    fireEvent.click(await screen.findByRole("button", { name: "Accept" }));

    await waitFor(() => expect(calls.some((call) => call.method === "PATCH")).toBe(true));
    const patch = calls.find((call) => call.method === "PATCH")!;
    expect(patch.url).toBe("/api/corporations/corp1/advertising-agreements/ad1");
    expect(patch.body).toEqual({ action: "accept" });
    expect(await screen.findByText("Agreement accepted")).toBeTruthy();
  });

  it("does not offer accept to a pending buyer", async () => {
    stubFetch([
      {
        id: "ad1",
        role: "buyer",
        status: "pending",
        allocationShareBps: 2500,
        counterparty: { id: "supplier", name: "Media Co" },
      },
    ]);
    render(<AdvertisingAgreementsPanel corpId="corp1" />);

    await screen.findByText("Media Co");
    expect(screen.queryByRole("button", { name: "Accept" })).toBeNull();
  });

  it("cancels an active agreement", async () => {
    const calls = stubFetch([
      {
        id: "ad1",
        role: "buyer",
        status: "active",
        allocationShareBps: 2500,
        counterparty: { id: "supplier", name: "Media Co" },
      },
    ]);
    render(<AdvertisingAgreementsPanel corpId="corp1" />);

    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(calls.some((call) => call.method === "PATCH")).toBe(true));
    expect(calls.find((call) => call.method === "PATCH")!.body).toEqual({
      action: "cancel",
    });
    expect(await screen.findByText("Agreement canceled")).toBeTruthy();
  });

  it("surfaces a failed action without clearing the list", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (!init?.method || init.method === "GET") {
          return {
            ok: true,
            json: async () => ({
              agreements: [
                {
                  id: "ad1",
                  role: "supplier",
                  status: "pending",
                  allocationShareBps: 2500,
                  counterparty: { id: "buyer", name: "Buyer Co" },
                },
              ],
            }),
          };
        }
        return { ok: false, json: async () => ({ error: "allocation_exceeds_budget" }) };
      })
    );
    render(<AdvertisingAgreementsPanel corpId="corp1" ownsMediaSector />);

    fireEvent.click(await screen.findByRole("button", { name: "Accept" }));
    expect(await screen.findByText(/more than 100% of the buyer/)).toBeTruthy();
    expect(screen.queryByText(/allocation_exceeds_budget/)).toBeNull();
    expect(screen.getByText("Buyer Co")).toBeTruthy();
  });

  it("collapses the buyer entry point on a corporation without media sectors", async () => {
    const calls = stubFetch([]);
    render(<AdvertisingAgreementsPanel corpId="corp1" ownsMediaSector={false} />);
    await screen.findByText("Buy coverage advertising from a media corporation");
    expect(calls.length).toBeGreaterThan(0);
    expect(screen.queryByText("Coverage advertising")).toBeNull();
  });

  it("hides the proposal entry and form when no suppliers are available", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => ({
        ok: true,
        json: async () =>
          url.endsWith("/suppliers")
            ? { buyerMarketingPerTurnAnchor: 0, liquidCurrencyCode: null, suppliers: [] }
            : { agreements: [] },
      }))
    );
    render(<AdvertisingAgreementsPanel corpId="corp1" />);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(screen.queryByText("Buy coverage advertising from a media corporation")).toBeNull();
    expect(screen.queryByLabelText("Media corporation")).toBeNull();
    expect(screen.queryByRole("button", { name: "Propose agreement" })).toBeNull();
  });

  it("shows live agreements in full on a corporation without media sectors", async () => {
    stubFetch([
      {
        id: "ad1",
        role: "buyer",
        status: "active",
        allocationShareBps: 1000,
        counterparty: { id: "supplier", name: "Media Co" },
      },
    ]);
    render(<AdvertisingAgreementsPanel corpId="corp1" ownsMediaSector={false} />);
    expect(await screen.findByText("Media Co")).toBeTruthy();
    expect(screen.getByText("Coverage advertising")).toBeTruthy();
  });
  it("hides supplier controls and management copy when GET denies CEO access", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: false,
      json: async () => ({ error: "Forbidden" }),
    }));
    vi.stubGlobal("fetch", fetchMock);
    const { container } = render(<AdvertisingAgreementsPanel corpId="corp1" ownsMediaSector />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(container.textContent).toBe("");
    expect(screen.queryByRole("button")).toBeNull();
  });
  it("hides the previous corporation's controls immediately after switching corporations", async () => {
    const calls = stubFetch([
      {
        id: "ad1",
        role: "supplier",
        status: "pending",
        allocationShareBps: 2500,
        counterparty: { id: "buyer", name: "Buyer Co" },
      },
    ]);
    const { rerender, container } = render(
      <AdvertisingAgreementsPanel corpId="corp1" ownsMediaSector />
    );
    await screen.findByRole("button", { name: "Accept" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false, json: async () => ({ error: "Forbidden" }) }))
    );
    rerender(<AdvertisingAgreementsPanel corpId="corp2" ownsMediaSector />);
    expect(container.textContent).toBe("");
    expect(screen.queryByRole("button", { name: "Accept" })).toBeNull();
    expect(calls.length).toBeGreaterThan(0);
  });

  it("clears management access after a denied agreement refresh", async () => {
    stubFetch([
      {
        id: "ad1",
        role: "supplier",
        status: "pending",
        allocationShareBps: 2500,
        counterparty: { id: "buyer", name: "Buyer Co" },
      },
    ]);
    const { container } = render(<AdvertisingAgreementsPanel corpId="corp1" ownsMediaSector />);
    await screen.findByRole("button", { name: "Accept" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => ({
        ok: init?.method === "PATCH",
        json: async () => (init?.method === "PATCH" ? { success: true } : { error: "Forbidden" }),
      }))
    );
    fireEvent.click(screen.getByRole("button", { name: "Accept" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Accept" })).toBeNull());
    expect(container.textContent).toBe("");
  });

  it("ignores a previous corporation's response after its request is aborted", async () => {
    let finishOld: (value: unknown) => void = () => undefined;
    const oldResponse = new Promise((resolve) => {
      finishOld = resolve;
    });
    const fetchMock = vi.fn(async (url: string) =>
      url.includes("corp1/")
        ? oldResponse
        : { ok: false, json: async () => ({ error: "Forbidden" }) }
    );
    vi.stubGlobal("fetch", fetchMock);
    const { rerender, container } = render(
      <AdvertisingAgreementsPanel corpId="corp1" ownsMediaSector />
    );
    rerender(<AdvertisingAgreementsPanel corpId="corp2" ownsMediaSector />);
    await act(async () => {
      finishOld({
        ok: true,
        json: async () => ({
          agreements: [
            { id: "ad1", role: "supplier", status: "pending", allocationShareBps: 2500 },
          ],
        }),
      });
    });
    expect(container.textContent).toBe("");
    expect(screen.queryByRole("button")).toBeNull();
  });
});
