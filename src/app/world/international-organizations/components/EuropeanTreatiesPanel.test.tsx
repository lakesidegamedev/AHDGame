/** @vitest-environment happy-dom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import messages from "../../../../../messages/en/worldOrganizations.json";
import { EuropeanTreatyProvisionEditor } from "@/components/bills/EuropeanTreatyProvisionEditor";
import {
  decideTreaty,
  openingLadder1953,
} from "@/lib/internationalOrganizations/europeanIntegration/rules/integrationLadder";
import { treatyOptions } from "@/lib/internationalOrganizations/europeanIntegration/rules/treatyDecisions";
import { EuropeanTreatiesPanel } from "./EuropeanTreatiesPanel";

afterEach(cleanup);
const show = (node: React.ReactNode) =>
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      {node}
    </NextIntlClientProvider>
  );

describe("European treaty screens", () => {
  it("shows who has answered, the time left and what is still ahead", () => {
    const ladder = decideTreaty(openingLadder1953(0), "defence_community", "DE", {
      approved: true,
      decisionId: "b",
      turn: 4,
    });
    show(<EuropeanTreatiesPanel ladder={ladder} currentTurn={8} />);
    expect(screen.getByText("Open for ratification")).toBeTruthy();
    expect(screen.getByText(/160 turns left to answer/)).toBeTruthy();
    expect(screen.getAllByText("ratified")).toHaveLength(1);
    expect(screen.getAllByText("awaiting decision")).toHaveLength(5);
    expect(screen.getAllByText("Not yet proposed")).toHaveLength(10);
  });

  it("offers a bill author exactly the decisions open to the country", () => {
    const options = treatyOptions(openingLadder1953(0), "FR", 1);
    const onChange = vi.fn();
    show(<EuropeanTreatyProvisionEditor options={options} selected={null} onChange={onChange} />);
    const select = screen.getByRole("combobox");
    expect([...select.querySelectorAll("option")].map((o) => o.textContent)).toEqual([
      "No treaty decision",
      "Leave the Coal and Steel Community",
      "Ratify the European Defence Community",
      "Reject the European Defence Community",
    ]);
    fireEvent.change(select, { target: { value: "1" } });
    expect(onChange).toHaveBeenCalledWith({ treaty: "defence_community", action: "ratify" });
  });
});
