/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import messages from "../../messages/en/layout.json";
import { AdSlot } from "./AdSlot";
import { fetchJson } from "@/lib/observability/fetchJson";

const state = vi.hoisted(() => ({
  user: { id: "alice", patreonAdPreference: "all-ads" } as {
    id: string;
    patreonAdPreference: string;
  } | null,
}));
vi.mock("next/navigation", () => ({ usePathname: () => "/news" }));
vi.mock("@/contexts/AuthDataContext", () => ({
  useAuthMe: () => ({ user: state.user, loading: false }),
}));
vi.mock("@/lib/observability/fetchJson", () => ({ fetchJson: vi.fn(async () => ({})) }));
const ad = (id: string) => ({
  _id: id,
  imageUrl: `https://example.com/${id}.png`,
  linkUrl: null,
  altText: `Ad ${id}`,
  characterName: id,
});
const ok = (data: unknown) =>
  new Response(JSON.stringify(data), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
const show = () =>
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <AdSlot />
    </NextIntlClientProvider>
  );

beforeEach(() => {
  state.user = { id: "alice", patreonAdPreference: "all-ads" };
  vi.clearAllMocks();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("player banner hide", () => {
  it("hides the selected ad and displays and counts the next eligible ad", async () => {
    let next = 0;
    const fetchMock = vi.fn(async (url: string) =>
      url.endsWith("/hide")
        ? ok({ success: true })
        : ok({ ad: ad(++next === 1 ? "first" : "second") })
    );
    vi.stubGlobal("fetch", fetchMock);
    show();
    expect(await screen.findByAltText("Ad first")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Hide this ad" }));
    expect(await screen.findByAltText("Ad second")).toBeTruthy();
    expect(screen.queryByAltText("Ad first")).toBeNull();
    expect(fetchMock).toHaveBeenCalledWith("/api/player-ads/first/hide", { method: "POST" });
    await waitFor(() => expect(fetchJson).toHaveBeenCalledTimes(2));
    expect(vi.mocked(fetchJson).mock.calls.map((call) => call[0])).toEqual([
      "/api/player-ads/first/view",
      "/api/player-ads/second/view",
    ]);
  });
  it("removes the banner when no eligible ads remain", async () => {
    let next = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url.endsWith("/hide")
          ? ok({ success: true })
          : ok({ ad: ++next === 1 ? ad("first") : null })
      )
    );
    show();
    expect(await screen.findByAltText("Ad first")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Hide this ad" }));
    await waitFor(() => expect(screen.queryByAltText("Ad first")).toBeNull());
    expect(fetchJson).toHaveBeenCalledTimes(1);
  });
  it("keeps the current ad and reports an expired session or failed hide", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url.endsWith("/hide") ? new Response(null, { status: 401 }) : ok({ ad: ad("first") })
      )
    );
    show();
    expect(await screen.findByAltText("Ad first")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Hide this ad" }));
    expect((await screen.findByRole("alert")).textContent).toContain("sign in again");
    expect(screen.getByAltText("Ad first")).toBeTruthy();
    expect(fetchJson).toHaveBeenCalledTimes(1);
  });
  it("does not offer account preferences to guests or show ads to ad-free users", async () => {
    state.user = null;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ok({ ad: ad("first") }))
    );
    const view = show();
    expect(await screen.findByAltText("Ad first")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Hide this ad" })).toBeNull();
    state.user = { id: "alice", patreonAdPreference: "ad-free" };
    view.rerender(
      <NextIntlClientProvider locale="en" messages={messages}>
        <AdSlot />
      </NextIntlClientProvider>
    );
    await waitFor(() => expect(screen.queryByAltText("Ad first")).toBeNull());
  });
});
