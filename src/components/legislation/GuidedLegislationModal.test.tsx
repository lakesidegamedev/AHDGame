/** @vitest-environment happy-dom */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NextIntlClientProvider } from "next-intl";
import messages from "../../../messages/en/layout.json";
import { GuidedLegislationModal } from "./GuidedLegislationModal";

const mocks = vi.hoisted(() => ({
  postBill: vi.fn(),
  showToast: vi.fn(),
}));

vi.mock("@/contexts/ToastContext", () => ({
  useToast: () => ({ showToast: mocks.showToast }),
}));
vi.mock("@/lib/hooks/useEnabledCountryIds", () => ({
  useEnabledCountryIds: () => ["US", "UK", "JP"],
}));

vi.mock("@/components/bills/BillAutoFailWarning", () => ({
  postBillProposalWithElectionConfirmation: mocks.postBill,
}));

const catalog = {
  year: 1991,
  balanceNotice: "Game-calibrated provisional estimates for the 1991 reset.",
  taxes: [],
  metrics: [
    {
      id: "11",
      name: "Secondary completion",
      description: "Completion of secondary education by cohort age.",
    },
    {
      id: "16",
      name: "Effective health coverage",
      description: "Enrollment, service reach, and practical access to care.",
    },
  ],
  families: [
    {
      familyId: "L19",
      title: "Primary care access",
      domain: "Health and care",
      primaryMetricIds: ["16"],
      currentLaw: "Baseline coverage",
      currentLawDescription: "The existing national coverage framework.",
      currentChoice: "center",
      overseeingSeatId: "secretary_of_health",
      overseeingAgencyId: "us_health_department",
      overseeingAgencyName: "U.S. Department of Health and Human Services",
      options: [
        {
          option: { choice: "center", annualAllocation: 100 },
          title: "Baseline coverage",
          description: "Maintain the existing national coverage framework.",
          currentChoice: "center",
          currentAnnualAllocation: 100,
          annualAllocationDelta: 0,
          primaryMetricEffects: [{ metricId: "16", favorableNormalizedPoints: 0 }],
          balanceBasis: "game-calibrated-provisional",
        },
        {
          option: { choice: "center_left", annualAllocation: 125 },
          title: "Community clinic expansion",
          description: "Expand access through targeted public clinics.",
          currentChoice: "center",
          currentAnnualAllocation: 100,
          annualAllocationDelta: 25,
          primaryMetricEffects: [{ metricId: "16", favorableNormalizedPoints: 0.24 }],
          balanceBasis: "game-calibrated-provisional",
        },
      ],
    },
    {
      familyId: "L10",
      title: "School access",
      domain: "Education and skills",
      primaryMetricIds: ["11"],
      currentLaw: "Local provision",
      currentLawDescription: "The existing school access framework.",
      currentChoice: "center_right",
      overseeingSeatId: "secretary_of_education",
      overseeingAgencyId: "us_education_department",
      overseeingAgencyName: "U.S. Department of Education",
      options: [
        {
          option: { choice: "center_right", annualAllocation: 70 },
          title: "Local provision",
          description: "Maintain the existing local provision model.",
          currentChoice: "center_right",
          currentAnnualAllocation: 70,
          annualAllocationDelta: 0,
          primaryMetricEffects: [{ metricId: "11", favorableNormalizedPoints: 0 }],
          balanceBasis: "game-calibrated-provisional",
        },
        {
          option: { choice: "center", annualAllocation: 82 },
          title: "Portable school support",
          description: "Fund access while preserving local delivery choices.",
          currentChoice: "center_right",
          currentAnnualAllocation: 70,
          annualAllocationDelta: 12,
          primaryMetricEffects: [{ metricId: "11", favorableNormalizedPoints: 0.16 }],
          balanceBasis: "game-calibrated-provisional",
        },
      ],
    },
  ],
} as const;

const metricBoard = {
  metrics: [
    { id: "11", observation: { value: 82 } },
    { id: "16", observation: { value: 86 } },
  ],
};

function stubCatalog(
  response: unknown = catalog,
  legislationTypes: unknown[] = [],
  metricsResponse: unknown = metricBoard,
  corporationSearch: unknown = { results: [] }
) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      return {
        ok: true,
        json: async () =>
          url.includes("reset-legislation")
            ? response
            : url.includes("reset-metrics")
              ? metricsResponse
              : url.startsWith("/api/corporations/search")
                ? corporationSearch
                : legislationTypes,
      };
    })
  );
}

function renderModal(
  onSuccess = vi.fn(),
  countryId: "US" | "JP" | "UK" | "CA" | "IE" | "SCO" | "WAL" = "US",
  onClose = vi.fn(),
  options: {
    canSubmit?: boolean;
    hasActiveBill?: boolean;
    scope?: "national" | "regional";
    proposeViaPartyNpp?: boolean;
    partyNppUsesStateStrength?: boolean;
    offerTrade?: boolean;
    initialRequest?: { title: string; summary: string };
  } = {}
) {
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <GuidedLegislationModal
        countryId={countryId}
        endpoint={
          options.scope === "regional"
            ? "/api/country/UK/region/NIR/legislature/bills"
            : "/api/congress/bills"
        }
        scope={options.scope}
        regionId={options.scope === "regional" ? "NIR" : undefined}
        chambers={[
          { value: "house", label: "House" },
          { value: "senate", label: "Senate" },
        ]}
        initialChamber="house"
        canSubmit={options.canSubmit}
        proposeViaPartyNpp={options.proposeViaPartyNpp}
        partyNppUsesStateStrength={options.partyNppUsesStateStrength}
        offerTrade={options.offerTrade}
        hasActiveBill={options.hasActiveBill}
        initialRequest={options.initialRequest}
        onClose={onClose}
        onSuccess={onSuccess}
      />
    </NextIntlClientProvider>
  );
  return { onClose, onSuccess };
}

async function addProvision(domain: string, family: string, option: string) {
  fireEvent.change(await screen.findByLabelText("Policy domain"), {
    target: { value: domain },
  });
  fireEvent.click(screen.getByText(family).closest("button")!);
  fireEvent.click(screen.getByText(option).closest("button")!);
  fireEvent.click(screen.getByRole("button", { name: "Add to draft bill" }));
  expect(screen.getByRole("heading", { name: "Bill overview" })).toBeTruthy();
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("GuidedLegislationModal", () => {
  it.each(["US", "UK", "JP", "CA", "IE", "SCO", "WAL"] as const)(
    "shows observed metric directions for %s through policy selection and review",
    async (countryId) => {
      stubCatalog({ ...catalog, year: 2027 });
      renderModal(vi.fn(), countryId);
      fireEvent.change(await screen.findByLabelText("Policy domain"), {
        target: { value: "Health and care" },
      });
      fireEvent.click(screen.getByText("Primary care access").closest("button")!);
      expect(screen.getByText("At equilibrium")).toBeTruthy();
      expect(screen.getByText("▲")).toBeTruthy();
      expect(screen.queryByText(/Direction unavailable/)).toBeNull();
      fireEvent.click(screen.getByText("Community clinic expansion").closest("button")!);
      expect(screen.getByText("▲")).toBeTruthy();
      expect(screen.queryByText(/Direction unavailable/)).toBeNull();
    }
  );

  it("keeps Canadian directions unavailable when the observation is missing", async () => {
    stubCatalog({ ...catalog, year: 2027 }, [], { metrics: [] });
    renderModal(vi.fn(), "CA");
    fireEvent.change(await screen.findByLabelText("Policy domain"), {
      target: { value: "Health and care" },
    });
    fireEvent.click(screen.getByText("Primary care access").closest("button")!);
    expect(screen.getByText(/Direction unavailable/)).toBeTruthy();
    expect(screen.getByText("At equilibrium")).toBeTruthy();
    expect(screen.queryByText("▲")).toBeNull();
  });

  it("shows a downward direction for a Canadian option worse than current law", async () => {
    stubCatalog({
      ...catalog,
      year: 2027,
      families: catalog.families.map((family) => ({
        ...family,
        options: family.options.map((option) => ({
          ...option,
          primaryMetricEffects: option.primaryMetricEffects.map((effect) => ({
            ...effect,
            favorableNormalizedPoints: -effect.favorableNormalizedPoints,
          })),
        })),
      })),
    });
    renderModal(vi.fn(), "CA");
    fireEvent.change(await screen.findByLabelText("Policy domain"), {
      target: { value: "Health and care" },
    });
    fireEvent.click(screen.getByText("Primary care access").closest("button")!);
    expect(screen.getByText("▼")).toBeTruthy();
    expect(screen.queryByText(/Direction unavailable/)).toBeNull();
  });

  it("shows both leans for privacy options and preserves them through review", async () => {
    const fixture = {
      ...catalog,
      families: catalog.families.map((family, index) =>
        index === 0 ? { ...family, familyId: "L46" } : family
      ),
    };
    stubCatalog(fixture);
    renderModal();
    fireEvent.change(await screen.findByLabelText("Policy domain"), {
      target: { value: "Health and care" },
    });
    fireEvent.click(await screen.findByRole("button", { name: /Primary care access/ }));
    expect(screen.getAllByText("Economic").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Social").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: /Community clinic expansion/ }));
    expect(screen.getByText("Economic")).toBeTruthy();
    expect(screen.getByText("Social")).toBeTruthy();
  });

  it("proposes a 100% tariff from the current US Trade form", async () => {
    stubCatalog();
    mocks.postBill.mockResolvedValue({ response: { ok: true }, data: {}, cancelled: false });
    renderModal();
    fireEvent.change(await screen.findByLabelText("Policy domain"), { target: { value: "Trade" } });
    fireEvent.click(screen.getByRole("button", { name: "Tariffs" }));
    fireEvent.input(screen.getByLabelText("Rate"), { target: { value: "100" } });
    fireEvent.click(screen.getByRole("button", { name: "Add to draft bill" }));
    expect(screen.getByText(/100%.*tariff/i)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /tariff provisions/i }));
    expect((screen.getByLabelText("Rate") as HTMLInputElement).value).toBe("100");
    fireEvent.click(screen.getByRole("button", { name: "Add to draft bill" }));
    fireEvent.change(screen.getByLabelText("Bill title"), { target: { value: "Tariff Act" } });
    fireEvent.change(screen.getByLabelText("Summary"), {
      target: { value: "Adjust import duties." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Propose bill" }));
    await waitFor(() => expect(mocks.postBill).toHaveBeenCalledOnce());
    expect(mocks.postBill.mock.calls[0][0].body).toMatchObject({
      category: "trade",
      provisions: [{ type: "tariff", scopeType: "economy_wide", rate: 100 }],
    });
  });

  it.each(["embargo", "end_embargo"] as const)("submits a national Trade %s", async (action) => {
    stubCatalog();
    mocks.postBill.mockResolvedValue({ response: { ok: true }, data: {}, cancelled: false });
    renderModal();
    fireEvent.change(await screen.findByLabelText("Policy domain"), { target: { value: "Trade" } });
    expect(screen.queryByRole("option", { name: /US/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add to draft bill" }));
    expect(mocks.showToast).toHaveBeenCalledWith(
      expect.stringContaining("target country"),
      "error"
    );
    fireEvent.change(screen.getByLabelText("Action"), { target: { value: action } });
    fireEvent.change(screen.getByLabelText("Target country"), { target: { value: "JP" } });
    fireEvent.change(screen.getByLabelText("Direction"), { target: { value: "export" } });
    if (action === "embargo") {
      fireEvent.change(screen.getByLabelText("Restriction"), { target: { value: "cap" } });
      fireEvent.click(screen.getByRole("button", { name: "Add to draft bill" }));
      expect(mocks.showToast).toHaveBeenCalledWith(
        expect.stringContaining("non-negative cap"),
        "error"
      );
      fireEvent.change(screen.getByLabelText("Cap (units)"), { target: { value: "1000" } });
    }
    fireEvent.click(screen.getByRole("button", { name: "Add to draft bill" }));
    fireEvent.change(screen.getByLabelText("Bill title"), {
      target: { value: "Trade Restriction Act" },
    });
    expect(screen.getByText(/Costs 10 action points and 0 national influence/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Summary"), {
      target: { value: "Change trade restrictions." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Propose bill" }));
    await waitFor(() => expect(mocks.postBill).toHaveBeenCalledOnce());
    expect(mocks.postBill.mock.calls[0][0].body).toMatchObject({
      category: "trade",
      provisions: [
        {
          type: action,
          targetCountry: "JP",
          commodity: "all",
          direction: "export",
          ...(action === "embargo" ? { mode: "cap", cap: 1000 } : {}),
        },
      ],
    });
    if (action === "end_embargo")
      expect(mocks.postBill.mock.calls[0][0].body.provisions[0]).not.toHaveProperty("mode");
    fireEvent.click(screen.getByRole("button", { name: "Add another provision" }));
    expect(
      screen.getByLabelText("Target country").getAttribute("value") ??
        (screen.getByLabelText("Target country") as HTMLSelectElement).value
    ).toBe("JP");
  });

  it("files one national operating limit for a selected foreign company and industry", async () => {
    const targetCorporationId = "650000000000000000000001";
    stubCatalog(catalog, [], metricBoard, {
      results: [
        { id: targetCorporationId, name: "Example Industries", countryId: "JP", ticker: "EJ" },
        { id: "650000000000000000000002", name: "Example Domestic", countryId: "US", ticker: null },
      ],
    });
    mocks.postBill.mockResolvedValue({ response: { ok: true }, data: {}, cancelled: false });
    renderModal();
    fireEvent.change(await screen.findByLabelText("Policy domain"), { target: { value: "Trade" } });
    fireEvent.click(screen.getByRole("button", { name: "Corporate operating limit" }));
    fireEvent.change(screen.getByLabelText("Foreign company"), { target: { value: "Example" } });
    fireEvent.click(await screen.findByRole("button", { name: /Example Industries/ }));
    expect(screen.queryByRole("button", { name: /Example Domestic/ })).toBeNull();
    fireEvent.change(screen.getByLabelText("Industry"), { target: { value: "energy" } });
    fireEvent.click(screen.getByRole("button", { name: "Add to draft bill" }));
    expect(screen.getByText("Limit Example Industries")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Bill title"), {
      target: { value: "Operating Limits" },
    });
    fireEvent.change(screen.getByLabelText("Summary"), {
      target: { value: "Limit domestic sites." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Propose bill" }));
    await waitFor(() => expect(mocks.postBill).toHaveBeenCalledOnce());
    expect(mocks.postBill.mock.calls[0][0].body).toMatchObject({
      category: "trade",
      provisions: [
        { type: "corporate_operating_limit", targetCorporationId, sectorType: "energy" },
      ],
    });
  });

  it.each([{ scope: "regional" as const }, { scope: "national" as const, offerTrade: false }])(
    "hides Trade for unsupported endpoints (%j)",
    async (options) => {
      stubCatalog();
      renderModal(vi.fn(), "UK", vi.fn(), options);
      await screen.findByLabelText("Policy domain");
      await waitFor(() => expect(screen.getByRole("option", { name: "Subsidies" })).toBeTruthy());
      expect(screen.queryByRole("option", { name: "Trade" })).toBeNull();
    }
  );

  it("rejects mixing embargoes into a policy draft", async () => {
    stubCatalog();
    renderModal();
    await addProvision("Health and care", "Primary care access", "Community clinic expansion");
    fireEvent.click(screen.getByRole("button", { name: "Add another provision" }));
    fireEvent.change(await screen.findByLabelText("Policy domain"), { target: { value: "Trade" } });
    fireEvent.change(screen.getByLabelText("Target country"), { target: { value: "JP" } });
    fireEvent.click(screen.getByRole("button", { name: "Add to draft bill" }));
    expect(mocks.showToast).toHaveBeenCalledWith(
      "Embargoes require a separate national Trade bill.",
      "error"
    );
    expect(mocks.postBill).not.toHaveBeenCalled();
  });
  it.each([
    ["regional", "economy", "Economy, Work, Trade and Financial Affairs"],
    ["national", "economy", "Economy, Work, Trade and Financial Affairs"],
    ["regional", "economy", "Economy, work, trade, and fiscal affairs"],
    ["national", "economy", "Economy, work, trade, and fiscal affairs"],
  ] as const)(
    "submits the economic domain using a valid %s category",
    async (scope, expectedCategory, domain) => {
      stubCatalog({
        ...catalog,
        families: [{ ...catalog.families[0], domain, title: "Household Relief and Work Credits" }],
      });
      mocks.postBill.mockResolvedValue({ response: { ok: true }, data: {}, cancelled: false });
      renderModal(vi.fn(), scope === "regional" ? "UK" : "US", vi.fn(), {
        scope,
        proposeViaPartyNpp: true,
      });
      await addProvision(domain, "Household Relief and Work Credits", "Community clinic expansion");
      fireEvent.change(screen.getByLabelText("Bill title"), {
        target: { value: "Household Support Act" },
      });
      fireEvent.change(screen.getByLabelText("Summary"), {
        target: { value: "Support households through local authorities." },
      });
      fireEvent.click(screen.getByRole("button", { name: "Propose bill" }));
      await waitFor(() => expect(mocks.postBill).toHaveBeenCalledOnce());
      const request = mocks.postBill.mock.calls[0][0];
      expect(request.body.category).toBe(expectedCategory);
      expect(request.body.proposeViaPartyNpp).toBe(true);
      expect(request.body.provisions[0]).toEqual({
        type: "reset_law",
        familyId: "L19",
        scope,
        choice: "center_left",
        ...(scope === "regional" ? { regionId: "NIR" } : {}),
      });
    }
  );

  it("allows drafting during an active bill but disables and guards submission", async () => {
    stubCatalog();
    renderModal(vi.fn(), "JP", vi.fn(), { canSubmit: false, hasActiveBill: true });

    fireEvent.click(await screen.findByRole("button", { name: "Custom Bill" }));
    fireEvent.change(screen.getByLabelText("Bill title"), {
      target: { value: "Cabinet Policy Draft" },
    });
    fireEvent.change(screen.getByLabelText("Message body"), {
      target: { value: "Prepare this proposal while the existing bill is pending." },
    });

    const proposeButton = screen.getByRole("button", { name: "Propose bill" });
    expect(screen.getByText(/You already have a bill in progress/)).toBeTruthy();
    expect(proposeButton.hasAttribute("disabled")).toBe(true);
    fireEvent.click(proposeButton);
    expect(mocks.postBill).not.toHaveBeenCalled();
  });

  it.each(["pending", "failure"])("allows custom bills while catalogs are %s", async (state) => {
    vi.stubGlobal(
      "fetch",
      state === "pending"
        ? vi.fn(() => new Promise(() => {}))
        : vi.fn(async () => ({ ok: false, json: async () => ({ error: "Catalog unavailable" }) }))
    );
    mocks.postBill.mockResolvedValue({ response: { ok: true }, data: {}, cancelled: false });
    renderModal();
    expect(screen.getByRole("button", { name: "By Domain" }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Custom Bill" }));
    fireEvent.change(screen.getByLabelText("Bill title"), {
      target: { value: "Friendship Resolution" },
    });
    fireEvent.change(screen.getByLabelText("Message body"), {
      target: { value: "We celebrate our friendship." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Propose bill" }));
    await waitFor(() => expect(mocks.postBill).toHaveBeenCalledOnce());
    expect(mocks.postBill.mock.calls[0][0].body.provisions).toEqual([]);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText("Loading laws...")).toBeNull();
  });

  it("prefills a presidential request in the normal custom bill draft", async () => {
    stubCatalog();
    renderModal(vi.fn(), "US", vi.fn(), {
      initialRequest: { title: "Clean Water", summary: "Protect our water" },
    });
    fireEvent.click(await screen.findByRole("button", { name: "Custom Bill" }));
    expect((screen.getByLabelText("Bill title") as HTMLInputElement).value).toBe("Clean Water");
    expect((screen.getByLabelText("Message body") as HTMLTextAreaElement).value).toBe(
      "Protect our water"
    );
  });

  it("keeps long custom messages separate from policy summaries across path changes", async () => {
    stubCatalog();
    renderModal();
    await addProvision("Health and care", "Primary care access", "Community clinic expansion");
    fireEvent.change(screen.getByLabelText("Summary"), {
      target: { value: "Expand access to care." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add another provision" }));
    fireEvent.click(screen.getByRole("button", { name: "Custom Bill" }));
    expect((screen.getByLabelText("Message body") as HTMLTextAreaElement).value).toBe("");
    const message = "A long message. ".repeat(300);
    fireEvent.change(screen.getByLabelText("Message body"), { target: { value: message } });
    fireEvent.click(screen.getByRole("button", { name: "Change starting point" }));
    await addProvision("Health and care", "Primary care access", "Community clinic expansion");
    expect((screen.getByLabelText("Summary") as HTMLTextAreaElement).value).toBe(
      "Expand access to care."
    );
    fireEvent.click(screen.getByRole("button", { name: "Add another provision" }));
    fireEvent.click(screen.getByRole("button", { name: "Custom Bill" }));
    expect((screen.getByLabelText("Message body") as HTMLTextAreaElement).value).toBe(message);
  });

  it("blocks blank and overlong messages and allows retrying after a failed proposal", async () => {
    stubCatalog();
    mocks.postBill
      .mockResolvedValueOnce({
        response: { ok: false },
        data: { error: "Try again" },
        cancelled: false,
      })
      .mockResolvedValueOnce({ response: { ok: true }, data: {}, cancelled: false });
    const { onSuccess } = renderModal();
    fireEvent.click(screen.getByRole("button", { name: "Custom Bill" }));
    fireEvent.change(screen.getByLabelText("Bill title"), {
      target: { value: "Friendship Resolution" },
    });
    const body = screen.getByLabelText("Message body");
    const submit = screen.getByRole("button", { name: "Propose bill" });
    fireEvent.change(body, { target: { value: "   " } });
    expect(submit.hasAttribute("disabled")).toBe(true);
    fireEvent.change(body, { target: { value: "a".repeat(10001) } });
    expect(submit.hasAttribute("disabled")).toBe(true);
    expect(mocks.postBill).not.toHaveBeenCalled();
    fireEvent.change(body, { target: { value: "a".repeat(10000) } });
    expect(submit.hasAttribute("disabled")).toBe(false);
    fireEvent.click(submit);
    await waitFor(() => expect(mocks.showToast).toHaveBeenCalledWith("Try again", "error"));
    expect(onSuccess).not.toHaveBeenCalled();
    expect((body as HTMLTextAreaElement).value).toHaveLength(10000);
    fireEvent.click(submit);
    await waitFor(() => expect(onSuccess).toHaveBeenCalledOnce());
  });

  it("proposes a flavour-only custom bill with a long message and no provisions", async () => {
    stubCatalog();
    mocks.postBill.mockResolvedValue({ response: { ok: true }, data: {}, cancelled: false });
    const { onSuccess } = renderModal();
    fireEvent.click(await screen.findByRole("button", { name: "Custom Bill" }));
    expect(screen.getByRole("heading", { name: "Custom Bill" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add another provision" })).toBeNull();
    expect(screen.getByRole("button", { name: "Propose bill" }).hasAttribute("disabled")).toBe(
      true
    );
    const body = screen.getByLabelText("Message body");
    expect(body.getAttribute("maxlength")).toBe("10000");
    fireEvent.change(screen.getByLabelText("Bill title"), {
      target: { value: "Declaration of Friendship" },
    });
    const message = "We celebrate our friendship. ".repeat(200);
    fireEvent.change(body, { target: { value: message } });
    fireEvent.click(screen.getByRole("button", { name: "Propose bill" }));
    await waitFor(() => expect(mocks.postBill).toHaveBeenCalledOnce());
    expect(mocks.postBill).toHaveBeenCalledWith({
      url: "/api/congress/bills",
      body: {
        title: "Declaration of Friendship",
        summary: message.trim(),
        chamber: "house",
        category: "custom",
        provisions: [],
      },
    });
    expect(onSuccess).toHaveBeenCalledOnce();
  });

  it("clears policy provisions when switching a draft to a custom bill", async () => {
    stubCatalog();
    renderModal();
    await addProvision("Health and care", "Primary care access", "Community clinic expansion");
    fireEvent.click(screen.getByRole("button", { name: "Add another provision" }));
    fireEvent.click(screen.getByRole("button", { name: "Custom Bill" }));
    expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
    expect(screen.queryByText("Community clinic expansion")).toBeNull();
    expect(screen.getByText(/0 national influence/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Change starting point" }));
    expect(screen.getByLabelText("Policy domain")).toBeTruthy();
    expect(screen.queryByLabelText("Message body")).toBeNull();
  });

  it("populates metric names when the server response omits its metric definitions", async () => {
    const { metrics: _metrics, ...olderCatalogResponse } = catalog;
    stubCatalog(olderCatalogResponse);
    renderModal();

    fireEvent.click(await screen.findByRole("button", { name: "By Metric" }));

    expect(screen.getByRole("option", { name: "Secondary completion" })).toBeTruthy();
    const coverageOption = screen.getByRole("option", { name: "Effective health coverage" });
    expect(coverageOption).toBeTruthy();
    expect(coverageOption.getAttribute("title")).toContain("health coverage");

    fireEvent.change(screen.getByLabelText("Metric to affect"), { target: { value: "16" } });
    fireEvent.click(screen.getByText("Primary care access").closest("button")!);
    expect(screen.getByText("At equilibrium")).toBeTruthy();
    expect(screen.getByText("▲").className).toContain("text-body");
    expect(screen.queryByText(/Effective health coverage: \+0\.24$/)).toBeNull();
    expect(screen.getByText("Allocation $125/yr")).toBeTruthy();
    expect(screen.getByText("Budget change +$25/yr")).toBeTruthy();
    expect(screen.queryByText(/Metric 16/)).toBeNull();
    expect(screen.queryByText("v2")).toBeNull();
    expect(screen.getByText(/Overseeing agency:/).textContent).toContain(
      "U.S. Department of Health and Human Services"
    );
    expect(screen.queryByText(/us_health_department/)).toBeNull();
  });

  it("uses player-facing metric names for the metric path and review", async () => {
    stubCatalog();
    renderModal();

    fireEvent.click(await screen.findByRole("button", { name: "By Metric" }));
    const metricSelect = screen.getByLabelText("Metric to affect");
    expect(screen.getByRole("option", { name: "Effective health coverage" })).toBeTruthy();
    fireEvent.change(metricSelect, { target: { value: "16" } });
    expect(screen.queryByText(/L19/)).toBeNull();
    fireEvent.click(screen.getByText("Primary care access").closest("button")!);
    expect(screen.getByRole("heading", { name: "Primary care access" })).toBeTruthy();
    expect(screen.queryByText(/L19/)).toBeNull();
    fireEvent.click(screen.getByText("Community clinic expansion").closest("button")!);

    expect(screen.getByText("▲").className).toContain("text-body");
    expect(screen.getByText("Expected long-term effect")).toBeTruthy();
  });

  it("locks current law and returns to the overview while composing a multi-provision bill", async () => {
    stubCatalog();
    mocks.postBill.mockResolvedValue({
      response: { ok: true },
      data: {},
      cancelled: false,
    });
    const { onSuccess } = renderModal();

    fireEvent.change(await screen.findByLabelText("Policy domain"), {
      target: { value: "Health and care" },
    });
    fireEvent.click(screen.getByText("Primary care access").closest("button")!);
    expect(screen.getByText("Baseline coverage").closest("button")?.hasAttribute("disabled")).toBe(
      true
    );
    fireEvent.click(screen.getByText("Community clinic expansion").closest("button")!);
    fireEvent.click(screen.getByRole("button", { name: "Add to draft bill" }));

    expect(screen.getByRole("heading", { name: "Bill overview" })).toBeTruthy();
    expect(screen.getByText(/Health and Human Services/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add another provision" }));
    expect(screen.getByRole("heading", { name: "How do you want to find a law?" })).toBeTruthy();

    await addProvision("Education and skills", "School access", "Portable school support");
    fireEvent.change(screen.getByLabelText("Bill title"), {
      target: { value: "Community Opportunity Act" },
    });
    fireEvent.change(screen.getByLabelText("Summary"), {
      target: { value: "Expands targeted access to health care and education." },
    });
    fireEvent.change(screen.getByLabelText("Originating chamber"), {
      target: { value: "senate" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Propose bill" }));

    await waitFor(() => expect(mocks.postBill).toHaveBeenCalledOnce());
    expect(mocks.postBill).toHaveBeenCalledWith({
      url: "/api/congress/bills",
      body: {
        title: "Community Opportunity Act",
        summary: "Expands targeted access to health care and education.",
        chamber: "senate",
        category: "custom",
        provisions: [
          {
            type: "reset_law",
            familyId: "L19",
            scope: "national",
            choice: "center_left",
          },
          {
            type: "reset_law",
            familyId: "L10",
            scope: "national",
            choice: "center",
          },
        ],
      },
    });
    expect(mocks.showToast).toHaveBeenCalledWith("Bill proposed.", "success");
    expect(onSuccess).toHaveBeenCalledOnce();
  });

  it("returns to the existing bill from every provision step without losing the draft", async () => {
    stubCatalog();
    const { onClose } = renderModal();

    await addProvision("Health and care", "Primary care access", "Community clinic expansion");
    fireEvent.change(screen.getByLabelText("Bill title"), {
      target: { value: "Community Care Act" },
    });
    fireEvent.change(screen.getByLabelText("Summary"), {
      target: { value: "Expands access to community clinics." },
    });

    fireEvent.click(screen.getByRole("button", { name: "Add another provision" }));
    expect(screen.getByRole("button", { name: "Back to bill" })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Policy domain"), {
      target: { value: "Education and skills" },
    });
    expect(screen.getByRole("button", { name: "Back to bill" })).toBeTruthy();
    fireEvent.click(screen.getByText("School access").closest("button")!);
    expect(screen.getByRole("button", { name: "Back to bill" })).toBeTruthy();
    fireEvent.click(screen.getByText("Portable school support").closest("button")!);
    expect(screen.getByRole("button", { name: "Back to bill" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Bill overview" }));
    expect(screen.getByRole("heading", { name: "Bill overview" })).toBeTruthy();
    expect((screen.getByLabelText("Bill title") as HTMLInputElement).value).toBe(
      "Community Care Act"
    );
    expect((screen.getByLabelText("Summary") as HTMLTextAreaElement).value).toBe(
      "Expands access to community clinics."
    );
    expect(screen.getByText("Community clinic expansion")).toBeTruthy();
    expect(screen.queryByText("Portable school support")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Add another provision" }));
    fireEvent.click(screen.getByRole("button", { name: "Back to bill" }));
    expect(screen.getByRole("heading", { name: "Bill overview" })).toBeTruthy();
    expect(screen.getByText("Community clinic expansion")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Add another provision" }));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByRole("heading", { name: "Bill overview" })).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("closes on Escape when no bill draft exists", async () => {
    stubCatalog();
    const { onClose } = renderModal();
    await screen.findByLabelText("Policy domain");

    fireEvent.keyDown(document, { key: "Escape" });

    expect(onClose).toHaveBeenCalledOnce();
  });

  it("renders and submits a JP foreign-corporate exact-rate provision", async () => {
    stubCatalog(
      {
        ...catalog,
        families: [],
        metrics: [],
        taxes: [
          {
            id: "T03",
            title: "Foreign corporate tax",
            existingLegislationTypeId: "jp_foreign_corporation_tax",
          },
        ],
      },
      [
        {
          _id: "jp_foreign_corporation_tax",
          name: "Foreign Corporation Tax Act",
          taxSliderEstimate: {
            minRate: 0,
            maxRate: 65,
            step: 0.01,
            currentRate: 23,
            revenueDeltaPerPoint: 1_500_000_000,
          },
        },
      ]
    );
    mocks.postBill.mockResolvedValue({ response: { ok: true }, data: {}, cancelled: false });
    renderModal(vi.fn(), "JP");

    fireEvent.change(await screen.findByLabelText("Policy domain"), {
      target: { value: "Taxes" },
    });
    fireEvent.click(screen.getByText("Foreign corporate tax").closest("button")!);
    fireEvent.change(screen.getByLabelText(/Proposed/), { target: { value: "" } });
    expect(screen.getByRole("button", { name: "Review" }).hasAttribute("disabled")).toBe(true);
    fireEvent.change(screen.getByLabelText(/Proposed/), { target: { value: "27.25" } });
    expect(screen.getByTestId("tax-revenue-preview").textContent).toMatch(
      /Projected annual revenue change: \+.*6\.4B\/yr/
    );
    fireEvent.click(screen.getByRole("button", { name: "Review" }));

    expect(screen.getByText(/Current rate 23%/).textContent).toContain("27.25%");
    expect(screen.getByTestId("tax-revenue-preview").textContent).toMatch(
      /Projected annual revenue change: \+.*6\.4B\/yr/
    );
    fireEvent.click(screen.getByRole("button", { name: "Add to draft bill" }));
    fireEvent.change(screen.getByLabelText("Bill title"), {
      target: { value: "Foreign Enterprise Revenue Act" },
    });
    fireEvent.change(screen.getByLabelText("Summary"), {
      target: { value: "Adjusts the statutory rate on foreign corporate profits." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Propose bill" }));

    await waitFor(() => expect(mocks.postBill).toHaveBeenCalledOnce());
    expect(mocks.postBill).toHaveBeenCalledWith({
      url: "/api/congress/bills",
      body: {
        title: "Foreign Enterprise Revenue Act",
        summary: "Adjusts the statutory rate on foreign corporate profits.",
        chamber: "house",
        category: "tax",
        provisions: [
          {
            legislationTypeId: "jp_foreign_corporation_tax",
            proposedRate: 27.25,
            effectDirection: 0,
          },
        ],
      },
    });
  });

  it("hides the Subsidies domain where the endpoint takes only reviewed laws and taxes", async () => {
    stubCatalog();
    render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <GuidedLegislationModal
          countryId="JP"
          endpoint="/api/country/jp/legislature/cabinet-bills"
          chambers={[]}
          initialChamber="cabinet"
          offerSubsidies={false}
          onClose={vi.fn()}
          onSuccess={vi.fn()}
        />
      </NextIntlClientProvider>
    );

    await screen.findByRole("option", { name: "Health and care" });
    expect(screen.queryByRole("option", { name: "Subsidies" })).toBeNull();
  });

  it("does not offer tax instruments that lack exact-rate metadata", async () => {
    stubCatalog({
      ...catalog,
      families: [],
      metrics: [],
      taxes: [
        {
          id: "T03",
          title: "Foreign corporate tax",
          existingLegislationTypeId: "jp_foreign_corporation_tax",
        },
      ],
    });
    renderModal(vi.fn(), "JP");

    const domain = await screen.findByLabelText("Policy domain");
    expect(screen.queryByRole("option", { name: "Taxes" })).toBeNull();
    expect(domain).toBeTruthy();
  });

  it.each(["bias", "ban", "repeal_ban"] as const)(
    "proposes a Canadian union law through a party legislator: %s",
    async (action) => {
      stubCatalog();
      mocks.postBill.mockResolvedValue({ response: { ok: true }, data: {}, cancelled: false });
      renderModal(vi.fn(), "CA", vi.fn(), { proposeViaPartyNpp: true });

      fireEvent.change(await screen.findByLabelText("Policy domain"), {
        target: { value: "Union law" },
      });
      fireEvent.change(screen.getByLabelText("Union-law action"), { target: { value: action } });
      if (action === "bias") {
        fireEvent.change(screen.getByRole("slider"), { target: { value: "30" } });
      }
      fireEvent.click(screen.getByRole("button", { name: "Add to draft bill" }));
      fireEvent.click(screen.getByRole("button", { name: "Edit union-law provision" }));
      expect(
        screen.getByRole<HTMLSelectElement>("combobox", { name: "Union-law action" }).value
      ).toBe(action);
      fireEvent.click(screen.getByRole("button", { name: "Add to draft bill" }));

      fireEvent.change(screen.getByLabelText("Bill title"), {
        target: { value: "National Union Act" },
      });
      fireEvent.change(screen.getByLabelText("Summary"), {
        target: { value: "Set national union policy." },
      });
      fireEvent.click(screen.getByRole("button", { name: "Propose bill" }));
      await waitFor(() => expect(mocks.postBill).toHaveBeenCalledOnce());
      expect(mocks.postBill.mock.calls[0][0].body).toMatchObject({
        category: "industry",
        proposeViaPartyNpp: true,
        provisions: [
          action === "bias"
            ? { type: "union_law", bias: 30 }
            : { type: "union_law", bias: 0, banAction: action },
        ],
      });
    }
  );

  it.each(["national", "regional"] as const)(
    "drafts subsidies and mixed bills at %s scope",
    async (scope) => {
      stubCatalog();
      mocks.postBill.mockResolvedValue({ response: { ok: true }, data: {}, cancelled: false });
      renderModal(vi.fn(), scope === "regional" ? "UK" : "US", vi.fn(), { scope });
      const domesticLabel =
        scope === "regional"
          ? "Companies headquartered in this region only"
          : "Domestic companies only";

      fireEvent.change(await screen.findByLabelText("Policy domain"), {
        target: { value: "Subsidies" },
      });
      fireEvent.click(screen.getByText("Grant a subsidy").closest("button")!);
      fireEvent.change(screen.getByLabelText("Coverage"), { target: { value: "sector" } });
      const review = screen.getByRole("button", { name: "Review" });
      expect(review.hasAttribute("disabled")).toBe(true);
      fireEvent.change(screen.getByLabelText("Sector"), { target: { value: "manufacturing" } });
      fireEvent.click(screen.getByLabelText(domesticLabel));
      fireEvent.click(screen.getByRole("button", { name: "Review" }));
      fireEvent.click(screen.getByRole("button", { name: "Add to draft bill" }));
      expect(screen.getByText("Grant subsidy: Manufacturing")).toBeTruthy();

      fireEvent.click(screen.getByRole("button", { name: "Add another provision" }));
      fireEvent.change(await screen.findByLabelText("Policy domain"), {
        target: { value: "Subsidies" },
      });
      fireEvent.click(screen.getByText("End a subsidy").closest("button")!);
      expect(screen.queryByLabelText(domesticLabel)).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Review" }));
      fireEvent.click(screen.getByRole("button", { name: "Add to draft bill" }));

      fireEvent.change(screen.getByLabelText("Bill title"), {
        target: { value: "Industrial Support Act" },
      });
      fireEvent.change(screen.getByLabelText("Summary"), {
        target: { value: "Support domestic manufacturing." },
      });
      fireEvent.click(screen.getByRole("button", { name: "Propose bill" }));
      await waitFor(() => expect(mocks.postBill).toHaveBeenCalledOnce());
      expect(mocks.postBill.mock.calls[0][0].body).toMatchObject({
        category: "industry",
        provisions: [
          {
            type: "subsidy",
            scopeType: "sector",
            targetSectorType: "manufacturing",
            domesticOnly: true,
          },
          { type: "end_subsidy", scopeType: "economy_wide" },
        ],
      });

      fireEvent.click(screen.getByRole("button", { name: "Add another provision" }));
      await addProvision("Health and care", "Primary care access", "Community clinic expansion");
      fireEvent.click(screen.getByRole("button", { name: "Propose bill" }));
      await waitFor(() => expect(mocks.postBill).toHaveBeenCalledTimes(2));
      expect(mocks.postBill.mock.calls[1][0].body.category).toBe("custom");
      expect(mocks.postBill.mock.calls[1][0].body.provisions).toHaveLength(3);
    }
  );

  it("submits a chair-directed regional bill without a governor queue or client-chosen NPP", async () => {
    stubCatalog();
    mocks.postBill.mockResolvedValue({ response: { ok: true }, data: {}, cancelled: false });
    renderModal(vi.fn(), "UK", vi.fn(), {
      scope: "regional",
      proposeViaPartyNpp: true,
      partyNppUsesStateStrength: true,
    });
    await addProvision("Health and care", "Primary care access", "Community clinic expansion");
    fireEvent.change(screen.getByLabelText("Bill title"), {
      target: { value: "Regional Clinics Act" },
    });
    fireEvent.change(screen.getByLabelText("Summary"), {
      target: { value: "Expand regional clinics." },
    });
    expect(screen.getByText(/Filing costs 4 to 8 state party Political Strength/)).toBeTruthy();
    expect(screen.getByText(/Costs 4 to 8 state party Political Strength and/)).toBeTruthy();
    expect(screen.queryByText(/Costs 10 action points/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Propose bill" }));
    await waitFor(() => expect(mocks.postBill).toHaveBeenCalledOnce());
    const request = mocks.postBill.mock.calls[0][0];
    expect(request.url).toBe("/api/country/UK/region/NIR/legislature/bills");
    expect(request.body.proposeViaPartyNpp).toBe(true);
    expect(request.body.expectStatePartyStrength).toBe(true);
    expect(request.body.targetNppId).toBeUndefined();
    expect(request.body.provisions[0]).toMatchObject({ scope: "regional", regionId: "NIR" });
  });

  it("automatically queues a governor bill for an eligible party NPP without offering flavor-only bills", async () => {
    stubCatalog();
    mocks.postBill.mockResolvedValue({ response: { ok: true }, data: {}, cancelled: false });
    const onSuccess = vi.fn();
    render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <GuidedLegislationModal
          countryId="UK"
          endpoint="/api/country/uk/region/sco/office/legislation/queue"
          scope="regional"
          regionId="SCO"
          chambers={[]}
          initialChamber="regional"
          queue={{
            eligibleNpps: [
              { _id: "npp-1", name: "Morag Campbell" },
              { _id: "npp-2", name: "Second party legislator" },
            ],
          }}
          onClose={vi.fn()}
          onSuccess={onSuccess}
        />
      </NextIntlClientProvider>
    );

    expect(screen.getByRole("heading", { name: "Queue a bill" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Custom Bill" })).toBeNull();
    await addProvision("Health and care", "Primary care access", "Community clinic expansion");
    expect(screen.queryByLabelText("Originating chamber")).toBeNull();
    fireEvent.change(screen.getByLabelText("Bill title"), {
      target: { value: "Clinic Access Act" },
    });
    fireEvent.change(screen.getByLabelText("Summary"), {
      target: { value: "Expand community clinics." },
    });
    const queueButton = screen.getByRole("button", { name: "Queue bill" });
    expect(queueButton.hasAttribute("disabled")).toBe(false);
    expect(screen.queryByLabelText("Introducing NPP")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Queue bill" }));

    await waitFor(() => expect(onSuccess).toHaveBeenCalledOnce());
    const request = mocks.postBill.mock.calls[0][0];
    expect(request.url).toBe("/api/country/uk/region/sco/office/legislation/queue");
    expect(request.body).toMatchObject({
      targetNppId: "npp-1",
      provisions: [
        {
          type: "reset_law",
          familyId: "L19",
          scope: "regional",
          regionId: "SCO",
          choice: "center_left",
        },
      ],
    });
    expect(mocks.showToast).toHaveBeenCalledWith("Bill queued.", "success");
  });

  it("drafts and submits a national stimulus checks bill in the guided composer", async () => {
    stubCatalog({ ...catalog, nationalGdpLocal: 25_000_000_000_000 });
    mocks.postBill.mockResolvedValue({ response: { ok: true }, data: {}, cancelled: false });
    renderModal(vi.fn(), "US");

    fireEvent.change(await screen.findByLabelText("Policy domain"), {
      target: { value: "Stimulus checks" },
    });
    fireEvent.click(screen.getByRole("button", { name: "2% of GDP" }));
    fireEvent.change(screen.getByLabelText("Payout duration (turns)"), {
      target: { value: "10" },
    });
    expect(screen.getByTestId("stimulus-cost-preview").textContent).toContain("$500B");
    expect(screen.getByTestId("stimulus-cost-preview").textContent).toContain("$50B/turn");
    fireEvent.click(screen.getByRole("button", { name: "Include stimulus checks" }));

    expect(screen.getByText("Stimulus checks: 2% of GDP over 10 turns")).toBeTruthy();
    expect(screen.getByText(/Estimated one-time total \$500B \(\$50B\/turn\)/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Bill title"), {
      target: { value: "Household Stimulus Act" },
    });
    fireEvent.change(screen.getByLabelText("Summary"), {
      target: { value: "Send temporary stimulus checks to boost consumer demand." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Propose bill" }));

    await waitFor(() => expect(mocks.postBill).toHaveBeenCalledOnce());
    expect(mocks.postBill.mock.calls[0][0].body).toMatchObject({
      category: "economy",
      provisions: [{ type: "stimulus_checks", gdpPercent: 2, durationTurns: 10 }],
    });
  });

  it("renders all mechanical lever notes on level and review steps for multi-lever law families", async () => {
    stubCatalog({
      ...catalog,
      families: [
        {
          familyId: "L04",
          title: "Minimum wage",
          domain: "Economy, work, trade, and fiscal affairs",
          primaryMetricIds: ["11"],
          currentLaw: "Moderate floor",
          currentLawDescription: "Moderate statutory floor.",
          currentChoice: "center",
          overseeingSeatId: "secretary_of_labor",
          overseeingAgencyId: "us_labor_department",
          overseeingAgencyName: "U.S. Department of Labor",
          options: [
            {
              option: { choice: "center", annualAllocation: 10 },
              title: "Moderate floor",
              description: "Current statutory floor.",
              currentChoice: "center",
              currentAnnualAllocation: 10,
              annualAllocationDelta: 0,
              primaryMetricEffects: [{ metricId: "11", favorableNormalizedPoints: 0 }],
              balanceBasis: "game-calibrated-provisional",
            },
            {
              option: { choice: "far_left", annualAllocation: 15 },
              title: "Living wage floor",
              description: "Raises statutory wage floor sharply.",
              currentChoice: "center",
              currentAnnualAllocation: 10,
              annualAllocationDelta: 5,
              primaryMetricEffects: [{ metricId: "11", favorableNormalizedPoints: 0.2 }],
              balanceBasis: "game-calibrated-provisional",
            },
          ],
        },
      ],
    });
    renderModal(vi.fn(), "US");

    fireEvent.change(await screen.findByLabelText("Policy domain"), {
      target: { value: "Economy, work, trade, and fiscal affairs" },
    });
    fireEvent.click(screen.getByText("Minimum wage").closest("button")!);

    // L04 has primary (wageFloor) + secondary (workerDemandBoost, regulatoryCostPp) levers.
    expect(screen.getAllByText(/Direct effects/).length).toBeGreaterThan(0);
    expect(screen.getByText(/Wage floor: 65% of median pay/)).toBeTruthy();
    expect(screen.getByText(/Household goods demand: \+1\.9%/)).toBeTruthy();
    expect(screen.getByText(/Business margins: -0\.6pp \(compliance\)/)).toBeTruthy();

    fireEvent.click(screen.getByText("Living wage floor").closest("button")!);
    expect(screen.getByText("Estimated impact")).toBeTruthy();
    expect(screen.getByText(/Wage floor: 65% of median pay/)).toBeTruthy();
    expect(screen.getByText(/Household goods demand: \+1\.9%/)).toBeTruthy();
    expect(screen.getByText(/Business margins: -0\.6pp \(compliance\)/)).toBeTruthy();
  });

  it("filters law families live by keyword and resets cleanly from the empty state", async () => {
    stubCatalog();
    renderModal();

    fireEvent.click(await screen.findByRole("button", { name: "Browse all laws" }));
    expect(screen.getByTestId("law-search-count").textContent).toBe("2 laws");
    expect(screen.getByText("Primary care access")).toBeTruthy();
    expect(screen.getByText("School access")).toBeTruthy();

    const searchInput = screen.getByPlaceholderText("Search laws...") as HTMLInputElement;
    // Match by option title ("Community clinic expansion")
    fireEvent.change(searchInput, { target: { value: "clinic" } });
    expect(screen.getByTestId("law-search-count").textContent).toBe("1 of 2 laws");
    expect(screen.getByText("Primary care access")).toBeTruthy();
    expect(screen.getByText("Option: Community clinic expansion")).toBeTruthy();
    expect(screen.queryByText("School access")).toBeNull();

    // Match by familyId without rendering the raw ID in the card
    fireEvent.change(searchInput, { target: { value: "L10" } });
    expect(screen.getByTestId("law-search-count").textContent).toBe("1 of 2 laws");
    expect(screen.getByText("School access")).toBeTruthy();
    expect(screen.queryByText("Primary care access")).toBeNull();
    expect(screen.queryByText(/L10/)).toBeNull();

    // Inline Clear button resets the search bar
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(searchInput.value).toBe("");
    expect(screen.getByTestId("law-search-count").textContent).toBe("2 laws");

    // Empty state + Clear search button when nothing matches
    fireEvent.change(searchInput, { target: { value: "nonexistent-law" } });
    expect(screen.getByTestId("law-search-count").textContent).toBe("0 of 2 laws");
    const emptyState = screen.getByTestId("law-search-empty");
    expect(emptyState.textContent).toContain('No laws match "nonexistent-law".');
    expect(document.body.textContent).not.toMatch(/[—–]/);

    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(searchInput.value).toBe("");
    expect(screen.getByText("Primary care access")).toBeTruthy();
    expect(screen.getByText("School access")).toBeTruthy();
  });

  it("switches domains inline on the family step without clicking Back", async () => {
    stubCatalog();
    renderModal();

    fireEvent.change(await screen.findByLabelText("Policy domain"), {
      target: { value: "Health and care" },
    });
    const domainGroup = screen.getByRole("group", { name: "Policy domains" });
    expect(screen.getByText("Primary care access")).toBeTruthy();
    expect(screen.queryByText("School access")).toBeNull();
    expect(
      within(domainGroup)
        .getByRole("button", { name: /Health and care/ })
        .getAttribute("aria-pressed")
    ).toBe("true");

    // Switch directly to another policy domain without clicking Back
    fireEvent.click(within(domainGroup).getByRole("button", { name: /Education and skills/ }));
    expect(screen.getByText("School access")).toBeTruthy();
    expect(screen.queryByText("Primary care access")).toBeNull();
    expect(
      within(domainGroup)
        .getByRole("button", { name: /Education and skills/ })
        .getAttribute("aria-pressed")
    ).toBe("true");
    expect(
      within(domainGroup)
        .getByRole("button", { name: /Health and care/ })
        .getAttribute("aria-pressed")
    ).toBe("false");

    // Search for a law in a different domain, then widen to All domains from empty state
    fireEvent.change(screen.getByPlaceholderText("Search laws..."), {
      target: { value: "Primary care" },
    });
    expect(screen.getByTestId("law-search-empty").textContent).toContain(
      'No laws match "Primary care" in Education and skills.'
    );
    fireEvent.click(screen.getByRole("button", { name: "Search all domains" }));
    expect(
      within(domainGroup)
        .getByRole("button", { name: /All domains/ })
        .getAttribute("aria-pressed")
    ).toBe("true");
    expect(screen.getByText("Primary care access")).toBeTruthy();

    // Clear search and verify All domains lists every policy family
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.getByTestId("law-search-count").textContent).toBe("2 laws");
    expect(screen.getByText("Primary care access")).toBeTruthy();
    expect(screen.getByText("School access")).toBeTruthy();

    // Picking a law advances straight to the policy level step
    fireEvent.click(screen.getByText("School access").closest("button")!);
    expect(screen.getByRole("heading", { name: "School access" })).toBeTruthy();
  });

  it("supports quick-jump law search directly from the starting step", async () => {
    stubCatalog();
    renderModal();

    expect(await screen.findByLabelText("Policy domain")).toBeTruthy();
    const quickSearch = screen.getByPlaceholderText("Search laws...");
    fireEvent.change(quickSearch, { target: { value: "Portable school" } });
    expect(screen.getByTestId("law-search-count").textContent).toBe("1 of 2 laws");

    fireEvent.click(screen.getByText("School access").closest("button")!);
    expect(screen.getByRole("heading", { name: "School access" })).toBeTruthy();

    // Going Back lands on the family step with the search intact
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect((screen.getByPlaceholderText("Search laws...") as HTMLInputElement).value).toBe(
      "Portable school"
    );
    expect(screen.getByText("School access")).toBeTruthy();
  });

  it("shows crowded condition points and carries lever notes across level, review, and overview steps", async () => {
    stubCatalog(
      {
        ...catalog,
        activeLevers: { wageFloor: true, monopolyCharge: true },
        families: [
          ...catalog.families,
          {
            familyId: "L07",
            title: "Trade and customs regime",
            domain: "Trade and tariffs",
            primaryMetricIds: ["16"],
            currentLaw: "Balanced customs",
            currentLawDescription: "Current customs regime.",
            currentChoice: "center",
            overseeingSeatId: "secretary_of_commerce",
            overseeingAgencyId: "ca_commerce_department",
            options: [
              {
                option: { choice: "center", annualAllocation: 10 },
                title: "Balanced customs",
                description: "Keep duties steady.",
                currentChoice: "center",
                currentAnnualAllocation: 10,
                annualAllocationDelta: 0,
                primaryMetricEffects: [{ metricId: "16", favorableNormalizedPoints: 0 }],
                balanceBasis: "game-calibrated-provisional",
              },
              {
                option: { choice: "far_right", annualAllocation: 8 },
                title: "Free trade duties",
                description: "Cut customs barriers.",
                currentChoice: "center",
                currentAnnualAllocation: 10,
                annualAllocationDelta: -2,
                primaryMetricEffects: [{ metricId: "16", favorableNormalizedPoints: 0.4 }],
                balanceBasis: "game-calibrated-provisional",
              },
            ],
          },
        ],
      },
      [],
      {
        metrics: [
          {
            id: "16",
            observation: { value: 86 },
            policyPressure: { netLaw: 1.4, cabinet: 0, combined: 1.1 },
          },
        ],
      }
    );
    renderModal(vi.fn(), "CA");

    fireEvent.change(await screen.findByLabelText("Policy domain"), {
      target: { value: "Trade and tariffs" },
    });
    fireEvent.click(screen.getByText("Trade and customs regime").closest("button")!);
    expect(screen.getByText(/Overseeing agency:/).textContent).toContain("Commerce Department");
    expect(screen.queryByText(/ca_commerce_department/)).toBeNull();
    expect(screen.getAllByText("Far Right").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText(/crowded/)).toBeTruthy();
    expect(
      screen.getByText("Shipping cost on imports: 20% lower than now, within 12 turns.")
    ).toBeTruthy();

    fireEvent.click(screen.getByText("Free trade duties").closest("button")!);
    expect(
      screen.getByText("Shipping cost on imports: 20% lower than now, within 12 turns.")
    ).toBeTruthy();
    expect(screen.getByText(/crowded/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Add to draft bill" }));
    expect(
      screen.getByText("Shipping cost on imports: 20% lower than now, within 12 turns.")
    ).toBeTruthy();
  });
});
