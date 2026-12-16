// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CongressLeadershipTab } from "./CongressLeadershipTab";

vi.mock("./SpeakerSection", () => ({
  SpeakerSection: ({ onDeclare, declaring }: { onDeclare: () => void; declaring: boolean }) => (
    <button type="button" onClick={onDeclare} disabled={declaring}>
      Declare for speaker
    </button>
  ),
}));

const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();

beforeEach(() => {
  fetchMock.mockReset().mockImplementation(async (url, init) => {
    if (init?.method === "POST") return Response.json({ message: "Leadership updated." });
    if (url === "/api/congress/speaker") {
      return Response.json({
        majorityParty: "party",
        houseComposition: [{ party: "party", partyName: "Majority party", seats: 5 }],
      });
    }
    if (url === "/api/congress/leaders") {
      return Response.json({
        isAdmin: true,
        leaders: [{ role: "majority_leader_house", label: "Majority leader", chamber: "house" }],
      });
    }
    if (url.includes("/congress/members")) return Response.json({ members: [] });
    return Response.json({});
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("CongressLeadershipTab recovery", () => {
  it("shows a retry when a leadership section responds with an HTTP failure", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }));
    render(<CongressLeadershipTab activeTab="house" countryId="US" />);
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Could not load all Congress leadership information."
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("button", { name: "Assign" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("reports a rejected leadership action and releases the declaration button", async () => {
    render(<CongressLeadershipTab activeTab="house" countryId="US" />);
    const declare = (await screen.findByRole("button", {
      name: "Declare for speaker",
    })) as HTMLButtonElement;
    fetchMock.mockRejectedValueOnce(new Error("Network unavailable"));
    fireEvent.click(declare);
    expect(declare.disabled).toBe(true);
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Could not update Congress leadership."
    );
    expect(declare.disabled).toBe(false);
    fireEvent.click(declare);
    expect(await screen.findByText("Leadership updated.")).toBeTruthy();
  });

  it("distinguishes malformed member data from an empty list after retry", async () => {
    render(<CongressLeadershipTab activeTab="house" countryId="US" />);
    const open = await screen.findByRole("button", { name: "Assign" });
    fetchMock.mockResolvedValueOnce(new Response("invalid JSON"));
    fireEvent.click(open);
    const modal = within(screen.getByRole("dialog", { name: "Assign leader" }));
    expect(modal.getByRole("status").textContent).toBe("Loading chamber members...");
    expect((await modal.findByRole("alert")).textContent).toBe("Could not load chamber members.");
    fireEvent.click(modal.getByRole("button", { name: "Retry" }));
    expect(await modal.findByText("No eligible chamber members.")).toBeTruthy();
    expect(modal.queryByRole("alert")).toBeNull();
    expect(
      (modal.getByRole("combobox", { name: "Chamber member" }) as HTMLSelectElement).disabled
    ).toBe(true);
  });

  it("keeps an assignment open with an accessible error after a failed submit", async () => {
    render(<CongressLeadershipTab activeTab="house" countryId="US" />);
    const open = await screen.findByRole("button", { name: "Assign" });
    fetchMock.mockResolvedValueOnce(
      Response.json({
        members: [{ characterId: "member", characterName: "Ada", state: "NY", party: "party" }],
      })
    );
    fireEvent.click(open);
    const modal = within(screen.getByRole("dialog", { name: "Assign leader" }));
    await modal.findByRole("option", { name: "Ada (I-NY)" });
    fireEvent.change(modal.getByRole("combobox", { name: "Chamber member" }), {
      target: { value: "member" },
    });
    fetchMock.mockResolvedValueOnce(new Response("Service unavailable", { status: 503 }));
    fireEvent.click(modal.getByRole("button", { name: "Assign" }));
    expect((await modal.findByRole("alert")).textContent).toBe("Could not assign this leader.");
    expect((modal.getByRole("button", { name: "Assign" }) as HTMLButtonElement).disabled).toBe(
      false
    );
    fireEvent.click(modal.getByRole("button", { name: "Assign" }));
    expect(await screen.findByText("Leadership updated.")).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "Assign leader" })).toBeNull();
  });
});
