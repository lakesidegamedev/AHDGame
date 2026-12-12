/**
 * @vitest-environment happy-dom
 */
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render as rtlRender, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import enCorporations from "../../../../../../../messages/en/corporations.json";
import deCorporations from "../../../../../../../messages/de/corporations.json";
import RetailSiteControlPanel from "./RetailSiteControlPanel";
import { assortmentProfile } from "@/lib/stores/rules/stock/assortment";
import { resolveRetailSectorConfig } from "@/lib/stores/rules/stock/sectorConfig";

function render(ui: ReactElement, locale: "en" | "de" = "en") {
  return rtlRender(
    <NextIntlClientProvider
      locale={locale}
      messages={locale === "de" ? deCorporations : enCorporations}
    >
      {ui}
    </NextIntlClientProvider>
  );
}

const baseConfig = resolveRetailSectorConfig("brick_mortar", {
  range: ["food", "consumer_goods"],
  pricingMode: "auto",
});

function mockRetailApi() {
  const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      const body = JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>;
      const next = resolveRetailSectorConfig("brick_mortar", {
        ...baseConfig,
        ...body,
      });
      return {
        ok: true,
        json: async () => ({
          config: next,
          assortment: assortmentProfile(next.range.length),
        }),
      };
    }
    return {
      ok: true,
      json: async () => ({
        config: baseConfig,
        assortment: assortmentProfile(baseConfig.range.length),
        scope: { distinctSectorTypes: 1, runningCostDelta: -0.12, runningCostMultiplier: 0.88 },
        chain: { stateCount: 3, operatingCostMultiplier: 0.94, loyaltyBonus: 0.04 },
        stockLedger: null,
      }),
    };
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("RetailSiteControlPanel", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("renders consumer-only guidance, presets, and applies the Aldi discount chain preset", async () => {
    const fetchMock = mockRetailApi();
    const onSaved = vi.fn();

    render(
      <RetailSiteControlPanel
        corpId="corp-1"
        sectorId="sector-1"
        strategyId="brick_mortar"
        isCeo={true}
        onSaved={onSaved}
      />
    );

    expect(
      await screen.findByText(/Retail stores carry household consumer goods only/)
    ).toBeTruthy();
    expect(screen.getByText(/Scope: -12% \(1 sectors\)/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Discount Food Chain/ }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/corporations/corp-1/sectors/sector-1/pricing?scope=retail-config",
        expect.objectContaining({
          method: "POST",
          body: expect.stringContaining('"range":["food"]'),
        })
      )
    );
    expect(await screen.findByText(/Applied Discount Food Chain preset/)).toBeTruthy();
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it("switches pricing mode to Volume & Loss Leader and opens Manual controls", async () => {
    const fetchMock = mockRetailApi();

    render(
      <RetailSiteControlPanel
        corpId="corp-1"
        sectorId="sector-1"
        strategyId="brick_and_mortar"
        isCeo={true}
      />
    );

    await screen.findByText(/Quick playbooks/);

    fireEvent.click(screen.getByRole("button", { name: /Volume & Loss Leader/ }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/corporations/corp-1/sectors/sector-1/pricing?scope=retail-config",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ pricingMode: "volume_leader" }),
        })
      )
    );

    fireEvent.click(screen.getByRole("button", { name: /^Manual/ }));
    expect(await screen.findByText("Manual pricing controls")).toBeTruthy();
  });

  it("renders nothing for non-CEO viewers", () => {
    const { container } = render(
      <RetailSiteControlPanel
        corpId="corp-1"
        sectorId="sector-1"
        strategyId="brick_and_mortar"
        isCeo={false}
      />
    );
    expect(container.firstChild).toBeNull();
  });

  it("renders translated German copy under the de locale", async () => {
    mockRetailApi();
    render(
      <RetailSiteControlPanel
        corpId="corp-1"
        sectorId="sector-1"
        strategyId="brick_mortar"
        isCeo={true}
      />,
      "de"
    );
    expect(await screen.findByText("Einzelhandels-Einstellungen")).toBeTruthy();
    expect(screen.getByText(/Schnellvorlagen/)).toBeTruthy();
  });
});
