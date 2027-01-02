/** @vitest-environment happy-dom */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { calculateLiveFiscalImpactPreview } from "@/lib/legislature/rules/fiscalImpactPreview";
import { LiveFiscalImpactPreviewPanel } from "./LiveFiscalImpactPreviewPanel";

afterEach(() => cleanup());

describe("LiveFiscalImpactPreviewPanel", () => {
  it("renders nothing when no fiscal change is drafted", () => {
    const preview = calculateLiveFiscalImpactPreview({ baseline: null });
    const { container } = render(
      <LiveFiscalImpactPreviewPanel preview={preview} currencyCode="USD" />
    );
    expect(container.innerHTML).toBe("");
  });

  it("renders revenue delta, effective rate changes, surplus shift, burden split, and debt ceiling warning", () => {
    const preview = calculateLiveFiscalImpactPreview({
      baseline: {
        gdp: 10_000_000_000,
        annualRevenue: 2_000_000_000,
        annualSpending: 2_400_000_000,
        debtPrincipal: 9_800_000_000,
        debtCeiling: 10_000_000_000,
      },
      taxProposals: [
        {
          id: "corp",
          label: "Corporate Tax",
          taxKey: "domesticCorporateTax",
          currentRate: 25,
          proposedRate: 21,
          revenueDeltaPerPoint: 50_000_000,
        },
        {
          id: "income",
          label: "Income Tax",
          taxKey: "incomeTax",
          currentRate: 20,
          proposedRate: 22,
          revenueDeltaPerPoint: 40_000_000,
        },
      ],
    });

    render(<LiveFiscalImpactPreviewPanel preview={preview} currencyCode="USD" />);

    expect(screen.getByText("Live fiscal impact preview")).toBeTruthy();
    expect(screen.getByText("Effective rate changes")).toBeTruthy();
    expect(screen.getByText("Corporate Tax")).toBeTruthy();
    expect(screen.getByText("Income Tax")).toBeTruthy();
    expect(screen.getByText("Estimated annual change in household taxes")).toBeTruthy();
    expect(screen.getByText("Estimated annual change in corporate taxes")).toBeTruthy();
    expect(screen.getByText("Higher tax burden")).toBeTruthy();
    expect(screen.getByText("Lower tax burden")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("debt ceiling");
  });
});
