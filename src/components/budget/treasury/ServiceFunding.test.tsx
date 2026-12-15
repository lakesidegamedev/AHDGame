/** @vitest-environment happy-dom */
import { expect, it } from "vitest";
import { NextIntlClientProvider } from "next-intl";
import { render, screen } from "@testing-library/react";
import en from "../../../../messages/en/appropriations.json";
import de from "../../../../messages/de/appropriations.json";
import { ServiceFunding } from "./ServiceFunding";

it.each([
  {
    locale: "en",
    messages: en,
    heading: "Public services on turn 60",
    status: "Government shutdown",
    plan: "$48,000",
  },
  {
    locale: "de",
    messages: de,
    heading: "Öffentliche Leistungen in Runde 60",
    status: "Regierungsstillstand",
    plan: "$48.000",
  },
])(
  "shows the zero limit during a shutdown in $locale",
  ({ locale, messages, heading, status, plan }) => {
    const { container } = render(
      <NextIntlClientProvider locale={locale} messages={messages} timeZone="UTC">
        <ServiceFunding
          funding={{
            turn: 60,
            status: "shutdown",
            lines: [{ category: "education", planned: 48000, available: 0 }],
          }}
          sym="$"
          label={() => "Schools"}
        />
      </NextIntlClientProvider>
    );
    expect(container.querySelector("details")?.open).toBe(true);
    expect(container.querySelector("summary")?.textContent).toContain(status);
    expect(screen.getByRole("table", { name: heading })).toBeTruthy();
    expect(screen.getByRole("rowheader").textContent).toBe(
      locale === "de" ? "Bildung" : "Education"
    );
    expect(screen.getAllByRole("cell").map((item) => item.textContent)).toEqual([plan, "$0"]);
  }
);
