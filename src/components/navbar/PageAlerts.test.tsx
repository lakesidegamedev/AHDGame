/** @vitest-environment happy-dom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, expect, it, vi } from "vitest";
import settings from "../../../messages/en/settings.json";
import messages from "../../../messages/en/nav.json";
import { PageAlerts, PageAlertBadge } from "./PageAlerts";

const navigation = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => navigation }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  navigation.push.mockClear();
});

const legislature = "/country/us/legislature";
const company = "/corporation/8";

function mount(rejectWrite = false) {
  let alerts = [
    {
      id: "company",
      type: "corp_sector_attacked",
      title: "Sector attack",
      href: company + "/sector/9",
      page: company,
      message: "Review the attack",
    },
    {
      id: "bill",
      type: "bill_vote_open",
      title: "Floor vote",
      href: "/congress/bills/7",
      page: legislature,
      message: "Cast your vote",
    },
  ];
  const writes: { method: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe("/api/notifications/page-alerts");
      if (init?.method) {
        const body = JSON.parse(String(init.body));
        writes.push({ method: init.method, body });
        if (rejectWrite) return { ok: false };
        const removed = new Set(body.ids ?? [body.id]);
        alerts = alerts.filter((row) => !removed.has(row.id));
      }
      return { ok: true, json: async () => ({ alerts }) };
    })
  );
  render(
    <NextIntlClientProvider locale="en" messages={{ ...messages, ...settings }}>
      <PageAlerts pathname={legislature} enabled corporationId={8}>
        <PageAlertBadge hrefs={[legislature]} />
        <PageAlertBadge hrefs={["/api/corporations/mine"]} />
      </PageAlerts>
    </NextIntlClientProvider>
  );
  return writes;
}

it("starts collapsed, prioritizes this page and opens only the chosen notification", async () => {
  const writes = mount();
  const banner = await screen.findByRole("button", { name: /Notifications.*2 unread/ });
  expect(banner.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByRole("link")).toBeNull();
  fireEvent.click(banner);
  expect(screen.getAllByRole("link")[0].textContent).toContain("Floor vote");
  fireEvent.click(screen.getByRole("link", { name: /Floor vote/ }));
  await waitFor(() => expect(navigation.push).toHaveBeenCalledWith("/congress/bills/7"));
  expect(writes).toEqual([{ method: "PATCH", body: { ids: ["bill"], page: legislature } }]);
  expect(screen.getAllByLabelText("1 need your response")).toHaveLength(1);
});

it("can close the drawer without changing unread status, or delete one without navigating", async () => {
  const writes = mount();
  const banner = await screen.findByRole("button", { name: /Notifications.*2 unread/ });
  fireEvent.click(banner);
  fireEvent.click(banner);
  expect(writes).toEqual([]);
  fireEvent.click(banner);
  fireEvent.click(screen.getByRole("button", { name: "Delete Sector attack" }));
  await waitFor(() => expect(screen.queryByRole("link", { name: /Sector attack/ })).toBeNull());
  expect(screen.getByRole("link", { name: /Floor vote/ })).toBeTruthy();
  expect(writes).toEqual([{ method: "DELETE", body: { id: "company", page: company } }]);
  expect(navigation.push).not.toHaveBeenCalled();
});

it("clears every displayed destination together", async () => {
  const writes = mount();
  fireEvent.click(await screen.findByRole("button", { name: /Notifications.*2 unread/ }));
  fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
  await waitFor(() => expect(screen.queryByRole("region", { name: "Notifications" })).toBeNull());
  expect(writes).toEqual([{ method: "PATCH", body: { ids: ["bill", "company"] } }]);
});

it("retains the row and offers retry after a failed delete", async () => {
  mount(true);
  fireEvent.click(await screen.findByRole("button", { name: /Notifications.*2 unread/ }));
  fireEvent.click(screen.getByRole("button", { name: "Delete Floor vote" }));
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Delete Floor vote" })).toBeTruthy();
});
