/** @vitest-environment happy-dom */
import { cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, expect, it } from "vitest";
import messages from "../../../messages/en/nav.json";
import { DevolutionDesireReadout } from "./DevolutionDesireReadout";

afterEach(cleanup);

it.each([
  ["CT", "Sovereignty Desire", "Washington", "Governor", "U.S.", "Congress"],
  ["CA_QC", "Sovereignty Desire", "Ottawa", "Premier", "Canadian", "the House of Commons"],
  ["SCO", "Independence Desire", "Westminster", "First Minister", "UK", "the House of Commons"],
])(
  "shows the local governments and consent body for %s",
  (stateId, desire, national, regional, country, consentBody) => {
    render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <DevolutionDesireReadout
          data={{
            stateId,
            previous: 25,
            trend: 0,
            policy: "pro",
            westminsterPolicy: "anti",
            inputs: {
              regionalApproval: 50,
              nationalApproval: 50,
              inflationPercent: 2,
              unemploymentGap: 0,
            },
            drivers: {
              policy: 0,
              westminsterPolicy: 0,
              regionalApproval: 0,
              nationalApproval: 0,
              inflation: 0,
              regionalEconomy: 0,
              meanReversion: 0,
            },
            delta: 0,
          }}
        />
      </NextIntlClientProvider>
    );

    expect(screen.getByRole("heading", { name: desire })).toBeTruthy();
    expect(screen.getByRole("heading", { name: `${national} stance` })).toBeTruthy();
    expect(screen.getByRole("heading", { name: `${regional} stance` })).toBeTruthy();
    expect(screen.getByText(`${national} approval 50.0%`)).toBeTruthy();
    expect(screen.getByText(`${country} inflation 2.0%`)).toBeTruthy();
    expect(
      screen.getByText(`Unemployment +0.0 points against the ${country} average`)
    ).toBeTruthy();
    expect(screen.getByText(`consent from ${consentBody}`, { exact: false })).toBeTruthy();
  }
);
