// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextIntlClientProvider } from "next-intl";
import { ExperimentalNavbar } from "./ExperimentalNavbar";
import en from "../../messages/en/nav.json";
import type { SearchResult } from "@/lib/search/types";

const { push } = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/profile",
  useRouter: () => ({ push }),
}));
vi.mock("next/image", () => ({ default: () => null }));
vi.mock("next/link", () => ({
  default: ({ children, ...props }: React.ComponentProps<"a">) => <a {...props}>{children}</a>,
}));
vi.mock("@/hooks/useCountryContext", () => ({
  useCountryContext: () => ({ pageCountry: "US", userCountry: "US" }),
}));
vi.mock("@/hooks/useActiveCharters", () => ({ useActiveCharters: () => [] }));
vi.mock("@/hooks/useActiveReferendumCampaign", () => ({
  useActiveReferendumCampaign: () => false,
}));
vi.mock("@/hooks/useActivePresidentElection", () => ({
  useActivePresidentElection: () => null,
}));
vi.mock("@/contexts/RegisteredCountriesContext", () => ({
  useActivePreset: () => "2019-default",
  useSiteBrand: () => "A House Divided",
  useEnabledCountries: () => ["US"],
  useCountryDisplayName: () => () => "United States",
}));
vi.mock("@/components/CountryFlag", () => ({ CountryFlag: () => null }));
vi.mock("./Avatar", () => ({ Avatar: () => null }));
vi.mock("@/components/navbar/ExperimentalUserMenu", () => ({
  ExperimentalUserMenu: () => null,
}));
vi.mock("@/components/navbar/ExperimentalMobileMenu", () => ({
  ExperimentalMobileMenu: () => null,
}));
vi.mock("@/lib/analytics/capture", () => ({ captureProductEvent: vi.fn() }));

const result: SearchResult = {
  type: "commodity",
  id: "steel",
  title: "Steel",
  subtitle: "Market & price data",
  href: "/commodity/steel",
};
const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  push.mockReset();
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(Response.json({ results: [result] }));
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("navbar header search result clicks", () => {
  it("opens the result on the mobile dock header through a real mousedown", async () => {
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <ExperimentalNavbar
          mobileLayout="dock"
          user={{ username: "viewer" }}
          showProfile
          homeState={{ id: "NY", name: "New York", countryId: "US" }}
        />
      </NextIntlClientProvider>
    );
    fireEvent.click(screen.getAllByRole("button", { name: en.nav.common.search })[0]);
    const input = screen.getAllByRole("combobox")[1];
    fireEvent.change(input, { target: { value: "steel" } });
    const option = await screen.findByRole("option", { name: /Steel/ });
    // A real browser dispatches mousedown before click; the document-level
    // outside-click handler runs in between and must not drop the click.
    fireEvent.mouseDown(option);
    fireEvent.mouseUp(option);
    fireEvent.click(option);
    await waitFor(() => expect(push).toHaveBeenCalledWith("/commodity/steel"));
  });
});
