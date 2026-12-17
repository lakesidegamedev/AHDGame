/** @vitest-environment happy-dom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, expect, it, vi } from "vitest";
import messages from "../../../messages/en/nav.json";
import { PageAlerts, PageAlertBadge } from "./PageAlerts";

const navigation = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => navigation }));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  navigation.push.mockClear();
});

const legislature = "/country/us/legislature";
const company = "/corporation/8";

const initialAlerts = [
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

function alertsPage(enabled = true) {
  return (
    <NextIntlClientProvider locale="en" messages={messages}>
      <PageAlerts pathname={legislature} enabled={enabled} corporationId={8}>
        <PageAlertBadge hrefs={[legislature]} />
        <PageAlertBadge hrefs={["/api/corporations/mine"]} />
      </PageAlerts>
    </NextIntlClientProvider>
  );
}

function mount(rejectWrite = false) {
  let alerts = initialAlerts;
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
  render(alertsPage());
  return writes;
}

it("starts collapsed, prioritizes this page and opens only the chosen notification", async () => {
  const writes = mount();
  const banner = await screen.findByRole("button", { name: "Notifications 2 unread" });
  expect(banner.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByRole("link")).toBeNull();
  fireEvent.click(banner);
  expect(screen.getByText("Vote open")).toBeTruthy();
  expect(screen.getAllByRole("link")[0].textContent).toContain("Floor vote");
  fireEvent.click(screen.getByRole("link", { name: (name) => name.includes("Floor vote") }));
  await waitFor(() => expect(navigation.push).toHaveBeenCalledWith("/congress/bills/7"));
  expect(writes).toEqual([{ method: "PATCH", body: { ids: ["bill"], page: legislature } }]);
  expect(screen.getAllByLabelText("1 need your response")).toHaveLength(1);
});

it("can close the drawer without changing unread status, or delete one without navigating", async () => {
  const writes = mount();
  const banner = await screen.findByRole("button", { name: "Notifications 2 unread" });
  fireEvent.click(banner);
  fireEvent.click(banner);
  expect(writes).toEqual([]);
  fireEvent.click(banner);
  fireEvent.click(screen.getByRole("button", { name: "Delete Sector attack" }));
  await waitFor(() =>
    expect(
      screen.queryByRole("link", { name: (name) => name.includes("Sector attack") })
    ).toBeNull()
  );
  expect(screen.getByRole("link", { name: (name) => name.includes("Floor vote") })).toBeTruthy();
  expect(writes).toEqual([{ method: "DELETE", body: { id: "company", page: company } }]);
  expect(navigation.push).not.toHaveBeenCalled();
});

it("clears every displayed destination together", async () => {
  const writes = mount();
  fireEvent.click(await screen.findByRole("button", { name: "Notifications 2 unread" }));
  fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
  await waitFor(() => expect(screen.queryByRole("region", { name: "Notifications" })).toBeNull());
  expect(writes).toEqual([{ method: "PATCH", body: { ids: ["bill", "company"] } }]);
});

it("retains the row and offers retry after a failed delete", async () => {
  mount(true);
  fireEvent.click(await screen.findByRole("button", { name: "Notifications 2 unread" }));
  fireEvent.click(screen.getByRole("button", { name: "Delete Floor vote" }));
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Delete Floor vote" })).toBeTruthy();
});

it("locks visibility and interval polls and reconciles changes after the active request", async () => {
  vi.useFakeTimers();
  const body = Promise.withResolvers<unknown>();
  const response = Response.json({});
  const readBody = vi.spyOn(response, "json").mockReturnValue(body.promise);
  const followUp = Promise.withResolvers<Response>();
  const fetchMock = vi.fn<typeof fetch>();
  fetchMock
    .mockResolvedValueOnce(response)
    .mockReturnValueOnce(followUp.promise)
    .mockResolvedValueOnce(Response.json({ alerts: [] }));
  vi.stubGlobal("fetch", fetchMock);
  render(alertsPage());

  await act(async () => vi.advanceTimersByTimeAsync(60_000));
  expect(readBody).toHaveBeenCalledOnce();
  document.dispatchEvent(new Event("visibilitychange"));
  window.dispatchEvent(new Event("ahd:page-alerts-changed"));
  window.dispatchEvent(new Event("ahd:page-alerts-changed"));
  expect(fetchMock).toHaveBeenCalledOnce();

  await act(async () => body.resolve({ alerts: initialAlerts }));
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("region", { name: "Notifications" })).toBeNull();
  await act(async () => followUp.resolve(Response.json({ alerts: [initialAlerts[0]] })));
  expect(screen.getByRole("button", { name: "Notifications 1 unread" })).toBeTruthy();

  await act(async () => vi.advanceTimersByTimeAsync(60_000));
  expect(fetchMock).toHaveBeenCalledTimes(3);
  expect(screen.queryByRole("region", { name: "Notifications" })).toBeNull();
});

it("aborts on disable and unmount and drops responses from the retired poller", async () => {
  vi.useFakeTimers();
  const oldBody = Promise.withResolvers<unknown>();
  const oldResponse = Response.json({});
  vi.spyOn(oldResponse, "json").mockReturnValue(oldBody.promise);
  const newResponse = Promise.withResolvers<Response>();
  const fetchMock = vi.fn<typeof fetch>();
  fetchMock.mockResolvedValueOnce(oldResponse).mockReturnValueOnce(newResponse.promise);
  vi.stubGlobal("fetch", fetchMock);

  const { rerender, unmount } = render(alertsPage());
  await act(async () => vi.advanceTimersByTimeAsync(0));
  const oldSignal = fetchMock.mock.calls[0][1]?.signal;
  window.dispatchEvent(new Event("ahd:page-alerts-changed"));
  rerender(alertsPage(false));
  expect(oldSignal?.aborted).toBe(true);
  rerender(alertsPage());
  expect(fetchMock).toHaveBeenCalledTimes(2);

  await act(async () => oldBody.resolve({ alerts: initialAlerts }));
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("region", { name: "Notifications" })).toBeNull();
  const newSignal = fetchMock.mock.calls[1][1]?.signal;
  unmount();
  expect(newSignal?.aborted).toBe(true);

  document.dispatchEvent(new Event("visibilitychange"));
  window.dispatchEvent(new Event("ahd:page-alerts-changed"));
  await act(async () => vi.advanceTimersByTimeAsync(60_000));
  expect(fetchMock).toHaveBeenCalledTimes(2);
});
