// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { CorpControls } from "./CorpControls";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("CorpControls", () => {
  it("resets recurring target value when switching from fixed dollar mode to percent mode", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ success: true }),
    });
    vi.stubGlobal("fetch", fetchMock);
    const onDone = vi.fn(async () => {});

    render(
      <CorpControls
        groupId="group-1"
        countryId="US"
        corp={{
          corporationId: "corp-1",
          name: "Ben Harrison Inc",
          liquidCapital: 412000000,
          countryId: "US",
          targetForGroup: { mode: "fixed", amount: 2500, percent: 0 },
          contributed: 28000,
          share: 0.4,
        }}
        rules={{
          minContribution: 100,
          maxContribution: 10000,
          corpTargetMax: 5000,
          corpTargetPercentCap: 0.01,
        }}
        onDone={onDone}
      />
    );

    expect(screen.getByText(/\$2,500\/turn/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Manage giving" }));
    const targetInput = screen.getByLabelText(/Amount \(max \$5,000\/turn\)/) as HTMLInputElement;
    expect(targetInput.value).toBe("2500");

    const percentBtn = screen.getByRole("button", { name: "% cash/turn" });
    fireEvent.click(percentBtn);
    expect(percentBtn.getAttribute("aria-pressed")).toBe("true");

    const percentInput = screen.getByLabelText(
      /Share of cash \(max 1%\/turn\)/
    ) as HTMLInputElement;
    expect(Number(percentInput.value)).toBeGreaterThan(0);
    expect(Number(percentInput.value)).toBeLessThanOrEqual(1);

    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as { mode: string; percent: number };
    expect(body.mode).toBe("percent");
    expect(body.percent).toBeCloseTo(0.005, 5);
    expect(onDone).toHaveBeenCalledTimes(1);
  });
});
