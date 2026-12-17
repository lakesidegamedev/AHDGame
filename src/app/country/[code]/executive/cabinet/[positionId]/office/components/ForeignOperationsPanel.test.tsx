// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ForeignOperationsPanel } from "./ForeignOperationsPanel";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("foreign operation restrictions panel", () => {
  it("shows a standing restriction and allows an authorized minister to lift it", async () => {
    const fetcher = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") return { ok: true, json: async () => ({ success: true }) };
      return {
        ok: true,
        json: async () => ({
          results: [
            { corporationId: "company", name: "Foreign Co", ticker: null, sectorType: "energy" },
          ],
        }),
      };
    });
    vi.stubGlobal("fetch", fetcher);
    render(<ForeignOperationsPanel countryId="US" canAct />);
    expect(await screen.findByText("Foreign Co - Energy")).toBeTruthy();
    expect(screen.getByText("last until lifted", { exact: false })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Lift" }));
    await waitFor(() =>
      expect(fetcher).toHaveBeenCalledWith(
        "/api/world/trade/embargoes?view=foreign-operations",
        expect.objectContaining({
          method: "POST",
          body: expect.stringContaining('"enabled":false'),
        })
      )
    );
  });
  it("finds a foreign company and submits the selected industry", async () => {
    const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") return { ok: true, json: async () => ({ success: true }) };
      if (url.startsWith("/api/corporations/search"))
        return {
          ok: true,
          json: async () => ({
            results: [
              { id: "foreign", name: "Foreign Co", ticker: "FOR", countryId: "UK" },
              { id: "home", name: "Home Co", countryId: "US" },
            ],
          }),
        };
      return { ok: true, json: async () => ({ results: [] }) };
    });
    vi.stubGlobal("fetch", fetcher);
    render(<ForeignOperationsPanel countryId="US" canAct />);
    fireEvent.change(screen.getByLabelText("Find a foreign company"), {
      target: { value: "Company" },
    });
    expect(await screen.findByText("Foreign Co (FOR)")).toBeTruthy();
    expect(screen.queryByText("Home Co", { exact: false })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Restrict" }));
    await waitFor(() =>
      expect(fetcher).toHaveBeenCalledWith(
        "/api/world/trade/embargoes?view=foreign-operations",
        expect.objectContaining({
          method: "POST",
          body: expect.stringContaining('"corporationId":"foreign"'),
        })
      )
    );
  });

  it("shows restrictions without mutation controls to a viewer", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          results: [{ corporationId: "c", name: "Foreign Co", ticker: null, sectorType: "energy" }],
        }),
      })
    );
    render(<ForeignOperationsPanel countryId="US" canAct={false} />);
    expect(await screen.findByText("Foreign Co - Energy")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Lift" })).toBeNull();
    expect(screen.queryByLabelText("Find a foreign company")).toBeNull();
  });
});
