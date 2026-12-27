/**
 * @vitest-environment happy-dom
 */
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render as rtlRender, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import enCorporations from "../../../../messages/en/corporations.json";
import deCorporations from "../../../../messages/de/corporations.json";
import CeoSupplyContractsPanel from "./CeoSupplyContractsPanel";
import type { SectorDetail } from "../CorporationPageTypes";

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

function makeSector(overrides: Partial<SectorDetail>): SectorDetail {
  return {
    _id: "sec-1",
    stateId: "TX",
    stateName: "Texas",
    sectorType: "manufacturing",
    sectorLabel: "Manufacturing",
    displayName: "Austin Consumer Plant",
    targetGrowthRate: 0,
    currentGrowthRate: 0,
    currentGrowthCost: 0,
    revenue: 1000,
    financialRevenue: 1000,
    realizedRevenue: 1000,
    profitMargin: 10,
    effectiveProfitMargin: 10,
    marketSharePercent: 5,
    unemploymentModifier: 0,
    gridReliabilityModifier: 0,
    corruptionModifier: 0,
    workforceSkillModifier: 0,
    crimeRateModifier: 0,
    broadbandModifier: 0,
    roadConditionModifier: 0,
    carbonEmissionsModifier: 0,
    costOfLivingModifier: 0,
    commodityModifier: 0,
    homeLocationModifier: 0,
    stateSectorSpecializationModifier: 0,
    inflationModifier: 0,
    debtToGdpModifier: 0,
    deficitToGdpModifier: 0,
    foreignTariffModifier: 0,
    domesticTariffMalus: 0,
    profit: 100,
    workers: 50,
    sellToRetailPool: true,
    ...overrides,
  };
}

describe("CeoSupplyContractsPanel", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("explains consumer-only retail routing and toggles producer auto-sell to retail pool", async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("scope=retail-pool") && init?.method === "POST") {
        return { ok: true, json: async () => ({ success: true, sellToRetailPool: false }) };
      }
      if (url.includes("view=counterparties")) {
        return {
          ok: true,
          json: async () => ({
            role: "seller",
            commodity: "consumer_goods",
            counterparties: [
              {
                corpId: "507f1f77bcf86cd799439011",
                name: "Walmart Stores",
                ticker: "WMT",
                isNpp: false,
                countryId: "US",
                sectorCount: 8,
                estimatedUnitsPerDay: 2400,
                sellThrough: null,
                sellToRetailPool: true,
                glutDiscountLikelyAccepted: null,
              },
            ],
          }),
        };
      }
      if (init?.method === "POST") {
        return { ok: true, json: async () => ({ success: true }) };
      }
      return { ok: true, json: async () => ({ agreements: [] }) };
    });
    vi.stubGlobal("fetch", fetchMock);
    const onRefresh = vi.fn();

    render(
      <CeoSupplyContractsPanel
        corpId="corp-prod"
        sectors={[
          makeSector({ _id: "sec-mfg", sectorType: "manufacturing", sellToRetailPool: true }),
          makeSector({
            _id: "sec-steel",
            sectorType: "extraction",
            sectorLabel: "Extraction",
            displayName: "Mesabi Mine",
          }),
        ]}
        supplyAgreementsEnabled={true}
        retailV2Enabled={true}
        onRefresh={onRefresh}
      />
    );

    expect(
      screen.getByText(/Only household consumer goods \(Food, Consumer goods, Electronics\)/)
    ).toBeTruthy();
    expect(screen.getByText(/trade direct with zero retail penalty/)).toBeTruthy();
    expect(screen.queryByText("Mesabi Mine")).toBeNull();

    const toggle = screen.getByRole("button", { name: /Auto-sell to retail pool: ON/ });
    fireEvent.click(toggle);

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/corporations/corp-prod/sectors/sec-mfg/policy?scope=retail-pool",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ sellToRetailPool: false }),
        })
      )
    );
    expect(
      await screen.findByRole("button", { name: /Auto-sell to retail pool: OFF/ })
    ).toBeTruthy();

    fireEvent.click(
      screen.getByRole("button", { name: "Send direct CEO-to-CEO contract request" })
    );

    await waitFor(() =>
      expect(screen.getByRole("option", { name: /Walmart Stores \(WMT\)/ })).toBeTruthy()
    );
    fireEvent.click(screen.getByRole("button", { name: "Send contract request" }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/corporations/corp-prod/supply-agreements",
        expect.objectContaining({
          method: "POST",
          body: expect.stringContaining('"volumeMode":"output_share"'),
        })
      )
    );
  });

  it("shows direct B2B notice when selecting steel and lets CEO accept incoming offers", async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("view=counterparties")) {
        return { ok: true, json: async () => ({ counterparties: [] }) };
      }
      if (init?.method === "PATCH") {
        return { ok: true, json: async () => ({ success: true }) };
      }
      return {
        ok: true,
        json: async () => ({
          agreements: [
            {
              _id: "ag-1",
              supplierCorpId: "corp-farm",
              supplierCorpName: "Heartland Farms",
              buyerCorpId: "corp-aldi",
              buyerCorpName: "Aldi US",
              commodity: "food",
              volumeCap: 1200,
              volumeMode: "output_share",
              outputShare: 1,
              pricePremium: -0.05,
              priceMode: "indexed",
              status: "pending",
              proposedByCorpId: "corp-farm",
              currentOffer: {
                revision: 2,
                proposedByCorpId: "corp-farm",
                volumeCap: 1200,
                volumeMode: "output_share",
                outputShare: 1,
                pricePremium: -0.05,
                priceMode: "indexed",
              },
            },
          ],
        }),
      };
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <CeoSupplyContractsPanel
        corpId="corp-aldi"
        sectors={[
          makeSector({
            _id: "sec-retail",
            sectorType: "retail",
            sectorLabel: "Retail",
            displayName: "Aldi TX",
          }),
        ]}
        supplyAgreementsEnabled={true}
        retailV2Enabled={true}
        onRefresh={vi.fn()}
      />
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Send direct CEO-to-CEO contract request" })
    );
    fireEvent.change(screen.getByLabelText("Contract commodity"), {
      target: { value: "steel" },
    });
    expect(
      screen.getByText(/Direct B2B commodity \(sells direct with zero retail DTC penalty\)/)
    ).toBeTruthy();

    expect(await screen.findByText(/100% of output \(up to 1200\/day\)/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Accept" }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/corporations/corp-aldi/supply-agreements/ag-1",
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({ action: "accept", reviewedRevision: 2 }),
        })
      )
    );
  });

  it("hides Retail V2 wholesale pool toggles and DTC friction copy when retailV2Enabled is false", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes("view=counterparties")) {
        return { ok: true, json: async () => ({ counterparties: [] }) };
      }
      return { ok: true, json: async () => ({ agreements: [] }) };
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <CeoSupplyContractsPanel
        corpId="corp-prod"
        sectors={[
          makeSector({ _id: "sec-mfg", sectorType: "manufacturing", sellToRetailPool: true }),
        ]}
        supplyAgreementsEnabled={true}
        retailV2Enabled={false}
        onRefresh={vi.fn()}
      />
    );

    expect(screen.getByRole("heading", { name: "Direct supply contracts" })).toBeTruthy();
    expect(screen.queryByText(/Auto-sell to retail pool/)).toBeNull();
    expect(screen.queryByText(/60% to 65%/)).toBeNull();
    expect(screen.queryByText(/zero retail DTC penalty/)).toBeNull();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  });

  it("renders translated German copy under the de locale", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes("view=counterparties")) {
        return { ok: true, json: async () => ({ counterparties: [] }) };
      }
      return { ok: true, json: async () => ({ agreements: [] }) };
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <CeoSupplyContractsPanel
        corpId="corp-prod"
        sectors={[
          makeSector({ _id: "sec-mfg", sectorType: "manufacturing", sellToRetailPool: true }),
        ]}
        supplyAgreementsEnabled={true}
        retailV2Enabled={true}
        onRefresh={vi.fn()}
      />,
      "de"
    );

    expect(
      screen.getByRole("heading", { name: "Einzelhandelskanal & direkte Lieferverträge" })
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /Auto-Verkauf an Einzelhandelspool: EIN/ })
    ).toBeTruthy();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  });
});
