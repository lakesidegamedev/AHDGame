// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { IssueOrderModal } from "./IssueOrderModal";
import type { LegislationTypeOption } from "@/lib/legislature/dto/stateLegislature";

vi.mock("@/hooks/useWorldFlags", () => ({
  useWorldFlags: () => ({ currentYear: 2027 }),
}));

const POLICY_LAW: LegislationTypeOption = {
  _id: "us_state_transit",
  name: "State Public Transit",
  description: "Governs state funding and operating support for public transit systems.",
  policyDomain: "infrastructure",
  subCategory: "transit",
  policyOptions: [
    {
      id: "opt_0",
      name: "Minimal Service",
      explanation: "Cuts transit subsidies to core routes only.",
      stance: "right",
      effectDirection: -1,
      economic: 2,
      social: 0,
    },
    {
      id: "opt_1",
      name: "Balanced Transit",
      explanation: "Maintains existing state transit funding.",
      stance: "center",
      effectDirection: 0,
      economic: 0,
      social: 0,
    },
    {
      id: "opt_2",
      name: "Expanded Rail & Bus",
      explanation: "Expands commuter rail and urban bus service statewide.",
      stance: "left",
      effectDirection: 1,
      economic: -2,
      social: -1,
    },
  ],
};

const TAX_LAW: LegislationTypeOption = {
  _id: "us_state_sales_tax",
  name: "State Sales Tax",
  description: "Sets the statewide general retail sales tax rate.",
  policyDomain: "taxes",
  subCategory: "sales_tax",
  policyOptions: [],
  taxSlider: {
    scope: "state",
    taxType: "salesTax",
    minRate: 0,
    maxRate: 20,
    step: 1,
    baselineRate: 6,
  },
  taxSliderEstimate: {
    minRate: 0,
    maxRate: 20,
    step: 1,
    baselineRate: 6,
    currentRate: 6,
    waypoints: [],
    revenueDeltaPerPoint: 500_000_000,
  },
};

describe("IssueOrderModal", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockImplementation((input: string | URL) => {
      const url = String(input);
      if (url.includes("/api/game/current-policies")) {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ us_state_transit: 1 }),
        });
      }
      if (url.includes("category=tax")) {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve([TAX_LAW]),
        });
      }
      if (url.includes("/api/game/legislation-types")) {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve([POLICY_LAW]),
        });
      }
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ orderId: "order-1" }),
      });
    });
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("displays policy description, option description, ideological lean badge, and 24-hour duration before issuing", async () => {
    render(
      <IssueOrderModal
        open={true}
        countryId="US"
        stateId="CA"
        existingOrderTypeIds={new Set()}
        gubernatorialActions={3}
        onClose={() => {}}
        onSuccess={() => {}}
      />
    );

    const policySelect = await screen.findByLabelText("Policy");
    await waitFor(() => {
      expect(policySelect.textContent).toContain("State Public Transit");
    });

    fireEvent.change(policySelect, { target: { value: "us_state_transit" } });

    expect(screen.getByTestId("order-policy-description").textContent).toContain(
      "Governs state funding and operating support for public transit systems."
    );
    expect(screen.getByTestId("order-option-description").textContent).toContain(
      "Expands commuter rail and urban bus service statewide."
    );
    expect(screen.getByTestId("order-ideological-lean").textContent).toBe("Left-leaning");
    expect(document.body.textContent).toContain("~24 hours");

    // Switching to the rightward shift flips the lean badge to Right-leaning.
    const cutBtn = screen.getByRole("button", { name: "▼ 1 AP Right Toward Minimal Service" });
    fireEvent.click(cutBtn);
    expect(screen.getByTestId("order-ideological-lean").textContent).toBe("Right-leaning");
  });

  it("surfaces state tax-slider policies under the taxes category and submits bounded temporary tax orders", async () => {
    const onSuccess = vi.fn();
    render(
      <IssueOrderModal
        open={true}
        countryId="US"
        stateId="CA"
        existingOrderTypeIds={new Set()}
        gubernatorialActions={3}
        onClose={() => {}}
        onSuccess={onSuccess}
      />
    );

    const categorySelect = screen.getByLabelText("Category");
    fireEvent.change(categorySelect, { target: { value: "tax" } });

    const policySelect = screen.getByLabelText("Policy");
    await waitFor(() => {
      expect(policySelect.textContent).toContain("State Sales Tax");
    });

    fireEvent.change(policySelect, { target: { value: "us_state_sales_tax" } });

    expect(screen.getByTestId("order-policy-description").textContent).toContain(
      "Sets the statewide general retail sales tax rate."
    );
    expect(document.body.textContent).toContain("Current rate:");
    expect(document.body.textContent).toContain("6%");
    expect(document.body.textContent).toContain("8%");
    expect(screen.getByTestId("order-ideological-lean").textContent).toBe("Left-leaning");

    const submitBtn = screen.getByRole("button", { name: "Issue (1 AP)" });
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(onSuccess).toHaveBeenCalledTimes(1);
    });
    const postCall = fetchMock.mock.calls.find((call) =>
      String(call[0]).includes("/office/orders")
    );
    expect(postCall).toBeDefined();
    expect(JSON.parse(String((postCall![1] as { body: string }).body))).toEqual({
      legislationTypeId: "us_state_sales_tax",
      effectDirection: 1,
      steps: 1,
    });
  });
});
