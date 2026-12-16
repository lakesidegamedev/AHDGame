/**
 * @vitest-environment happy-dom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { WhiteHouseAddressTab } from "./WhiteHouseAddressTab";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
}));

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function addressPayload(over: { viewerIsLeader: boolean; viewerIsAdmin: boolean }) {
  return {
    countryId: "US",
    stateId: "US_NATIONAL",
    currentTurn: 100,
    gubernatorialActions: 3,
    lastActionGrantedTurn: 99,
    nationalInfluence: 50,
    mostRecentAddress: null,
    addressAvailableAtTurn: 90,
    ...over,
  };
}

describe("WhiteHouseAddressTab country announcement", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("renders the Country announcement form inside the Address tab for the sitting leader and submits it", async () => {
    const fetchMock = vi.fn().mockImplementation((url: unknown, init?: RequestInit) => {
      const u = String(url);
      if (u.includes("/executive/address")) {
        return Promise.resolve(
          jsonResponse(addressPayload({ viewerIsLeader: true, viewerIsAdmin: false }))
        );
      }
      if (u.includes("/executive/announcements") && init?.method === "POST") {
        return Promise.resolve(jsonResponse({ ok: true }));
      }
      return Promise.resolve(jsonResponse({}));
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    render(<WhiteHouseAddressTab countryId="US" />);

    await waitFor(() =>
      expect(screen.getByRole("region", { name: "Country announcement" })).toBeTruthy()
    );

    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Budget update" } });
    fireEvent.change(screen.getByLabelText("Message"), {
      target: { value: "Congress votes this week." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send announcement" }));

    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Announcement sent."));
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/country/us/executive/announcements",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ title: "Budget update", message: "Congress votes this week." }),
      })
    );
  });

  it("hides the Country announcement form for non-leader admins opening the Address tab", async () => {
    global.fetch = vi
      .fn()
      .mockResolvedValue(
        jsonResponse(addressPayload({ viewerIsLeader: false, viewerIsAdmin: true }))
      ) as unknown as typeof fetch;

    render(<WhiteHouseAddressTab countryId="US" />);

    await waitFor(() => expect(screen.getByRole("button", { name: "Admin deliver" })).toBeTruthy());
    expect(screen.queryByRole("region", { name: "Country announcement" })).toBeNull();
  });
});
