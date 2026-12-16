// @vitest-environment happy-dom
import { cleanup, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, expect, it, vi } from "vitest";
import { MobileDock } from "./MobileDock";

vi.mock("./PageAlerts", () => ({
  PageAlertBadge: ({ hrefs }: { hrefs: string[] }) =>
    hrefs.includes("/api/corporations/mine") ? (
      <span aria-label="5 need your response">5</span>
    ) : null,
}));

afterEach(cleanup);

it("positions a direct-link tab's only badge beside the icon", () => {
  render(
    <NextIntlClientProvider
      locale="en"
      messages={{ nav: { dock: { label: "Mobile navigation" } } }}
    >
      <MobileDock
        tabs={[
          {
            id: "company",
            label: "Company",
            icon: <span data-testid="company-icon" />,
            href: "/api/corporations/mine",
            active: false,
          },
        ]}
        openSheet={null}
        onOpenSheet={() => {}}
        sheets={{}}
      />
    </NextIntlClientProvider>
  );

  const link = screen.getByRole("link", { name: /Company/ });
  const badge = within(link).getByLabelText("5 need your response");
  expect(screen.getByTestId("company-icon").parentElement?.contains(badge)).toBe(true);
  expect(badge.parentElement?.classList.contains("absolute")).toBe(true);
});
