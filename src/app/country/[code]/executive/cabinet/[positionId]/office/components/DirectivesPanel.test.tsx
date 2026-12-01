/** @vitest-environment happy-dom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { DirectivesPanel } from "./DirectivesPanel";
import type { CabinetPositionMechanics } from "@/lib/constants/cabinetMechanicsTypes";

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const mechanics: CabinetPositionMechanics = {
  positionId: "minister",
  department: "Ministry",
  nationalMetrics: [],
  regionalMetrics: [],
  tierSetting: {
    name: "Policy",
    description: "",
    defaultTier: "low",
    options: [{ id: "high", label: "High", description: "", effects: {} }],
  },
};
const props = { countryCode: "us", positionId: "minister", mechanics, regions: [] };

describe("DirectivesPanel", () => {
  it("offers the head the portfolio options", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue({
          ok: true,
          json: async () => ({ directives: [], isHead: true, isMinister: false }),
        })
    );
    render(<DirectivesPanel {...props} />);
    expect(await screen.findByText("issue")).toBeTruthy();
    expect(screen.getByText("Policy")).toBeTruthy();
  });
  it("lets the holder accept a proposed action", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue({
          ok: true,
          json: async () => ({
            directives: [{ _id: "1", status: "proposed", action: { kind: "tier", value: "high" } }],
            isHead: false,
            isMinister: true,
          }),
        })
    );
    render(<DirectivesPanel {...props} />);
    expect(await screen.findByText("Policy: High (proposed)")).toBeTruthy();
    expect(screen.getByText("accept")).toBeTruthy();
    expect(screen.queryByText("issue")).toBeNull();
  });
});
