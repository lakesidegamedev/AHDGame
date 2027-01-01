// @vitest-environment happy-dom
import { renderHook } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import elections from "../../../../../../messages/en/elections.json";
import { useAtlasMetricsText, useAtlasText } from "./useAtlasText";

const world = vi.hoisted(() => ({ mode: "full" }));
vi.unmock("next-intl");
vi.mock("@/contexts/RegisteredCountriesContext", () => ({ useRegionMode: () => world.mode }));

const wrapper = ({ children }: { children: ReactNode }) => (
  <NextIntlClientProvider locale="en" messages={elections}>
    {children}
  </NextIntlClientProvider>
);

describe("map wording", () => {
  afterEach(() => {
    world.mode = "full";
  });

  it("speaks of states in a world with 50 states", () => {
    expect(renderHook(() => useAtlasText(), { wrapper }).result.current("search")).toBe(
      "Find a state"
    );
  });

  it("speaks of regions in a macro-region world and keeps the shared text elsewhere", () => {
    world.mode = "rp";
    const t = renderHook(() => useAtlasText(), { wrapper }).result.current;
    expect(t("search")).toBe("Find a region");
    expect(t("inspect")).toBe("Region inspector");
    expect(t("description.house")).toBe("The leading party in each region’s House delegation");
    expect(t("zoomIn")).toBe("Zoom in");
    const m = renderHook(() => useAtlasMetricsText(), { wrapper }).result.current;
    expect(m("coverage", { count: 3, total: 4 })).toBe("Data for 3 of 4 regions");
  });
});
