/** @vitest-environment happy-dom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import messages from "../../../../messages/en/settings.json";
import { NOTIFICATION_TYPES } from "@/lib/db/types/notifications";
import { NotificationPreferencesPanel } from "./NotificationPreferencesPanel";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
function mount() {
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <NotificationPreferencesPanel />
    </NextIntlClientProvider>
  );
}
/** Groups start folded; open them all so every switch is on screen. */
async function openAllGroups() {
  const folded = await screen.findAllByRole("button", { expanded: false });
  for (const button of folded) fireEvent.click(button);
}

describe("notification controls", () => {
  it("can turn off destination badges and the inbox banner together", async () => {
    const preferences = { mutedTypes: [], snoozedTypes: [], mutePageAlerts: false };
    const fetch = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, json: async () => preferences })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ ...preferences, mutePageAlerts: true }),
      });
    vi.stubGlobal("fetch", fetch);
    mount();
    const control = await screen.findByRole("switch", { name: "Page alerts" });
    fireEvent.click(control);
    await waitFor(() => expect(control.getAttribute("aria-checked")).toBe("false"));
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ action: "pageAlerts", muted: true });
  });
  it("has a readable label for every notification type", () => {
    for (const type of NOTIFICATION_TYPES)
      expect(messages.settings.notifications.types).toHaveProperty(type);
  });
  it("explains live turn status without offering a switch for inbox delivery", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ mutedTypes: ["turn_advance"], snoozedTypes: [] }),
      })
    );
    mount();

    expect(await screen.findByRole("heading", { name: /^Elections/ })).toBeTruthy();
    await openAllGroups();
    expect(screen.getByText(/The in-game status bar tracks live turns/)).toBeTruthy();
    expect(screen.queryByRole("switch", { name: "Turn notifications" })).toBeNull();
  });
  it("loads existing preferences and restores the switch after a rejected save", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ mutedTypes: ["crisis"], snoozedTypes: [] }),
      })
      .mockResolvedValueOnce({ ok: false });
    vi.stubGlobal("fetch", fetch);
    mount();
    await openAllGroups();
    const control = await screen.findByRole("switch", {
      name: "National and international crises",
    });
    expect(control.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(control);
    await screen.findByText("Could not save. Your previous preference has been restored.");
    expect(control.getAttribute("aria-checked")).toBe("false");
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ type: "crisis", action: "unmute" });
  });
  it("retries a failed load and persists a mute", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce({ ok: false })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ mutedTypes: [], snoozedTypes: [] }) })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ mutedTypes: ["party_whip_issued"], snoozedTypes: [] }),
      });
    vi.stubGlobal("fetch", fetch);
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
    await openAllGroups();
    const control = await screen.findByRole("switch", { name: "Party whips" });
    fireEvent.click(control);
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Saved"));
    expect(control.getAttribute("aria-checked")).toBe("false");
  });
  it("groups alerts like the inbox and marks the ones that reach the phone", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue({ ok: true, json: async () => ({ mutedTypes: [], snoozedTypes: [] }) })
    );
    mount();
    expect(await screen.findByRole("heading", { name: /^Elections/ })).toBeTruthy();
    await openAllGroups();
    const vote = screen.getByRole("switch", {
      name: messages.settings.notifications.types.bill_vote_open,
    });
    expect(vote.closest(".border-b")?.textContent).toContain("Phone and desktop");
    const rd = screen.getByRole("switch", {
      name: messages.settings.notifications.types.rd_breakthrough,
    });
    expect(rd.closest(".border-b")?.textContent).not.toContain("Phone and desktop");
  });
});

describe("folded groups", () => {
  it("starts folded with an on-count, and a search opens matching groups", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue({ ok: true, json: async () => ({ mutedTypes: [], snoozedTypes: [] }) })
    );
    mount();
    expect(await screen.findByRole("heading", { name: /^Elections/ })).toBeTruthy();
    expect(screen.queryByRole("switch", { name: "Party whips" })).toBeNull();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "whip" } });
    expect(screen.getByRole("switch", { name: "Party whips" })).toBeTruthy();
  });
});
