// @vitest-environment happy-dom

import { render as testingRender, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { NextIntlClientProvider } from "next-intl";
import messages from "../../../../../messages/en/corporations.json";
import type { ReactElement } from "react";
import FreightMarketExplainer from "./FreightMarketExplainer";

function render(element: ReactElement) {
  return testingRender(
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={messages}>
      {element}
    </NextIntlClientProvider>
  );
}

describe("FreightMarketExplainer", () => {
  it("explains cargo classes, shared capacity, and why sold percentages differ", () => {
    render(<FreightMarketExplainer />);

    expect(screen.getByText(/one shared service market/i)).toBeTruthy();
    expect(
      screen.getByText(/not separate freight products or reserved capacity pools/i)
    ).toBeTruthy();
    expect(screen.getByText(/three times as much TEU/i)).toBeTruthy();
    expect(
      screen.getByText(/sector's sold percentage shows only the share captured/i)
    ).toBeTruthy();
  });

  it("explains state-first clearing and national spillover on funded worlds", () => {
    render(<FreightMarketExplainer funded modelled />);

    expect(screen.getByText(/local buyers filled in-state first/i)).toBeTruthy();
    expect(screen.getByText(/spills into the national book/i)).toBeTruthy();
    expect(screen.getByText(/total supply and demand per turn/i)).toBeTruthy();
    expect(screen.getByText(/no funded book is available/i)).toBeTruthy();
  });
});
