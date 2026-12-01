/** @vitest-environment happy-dom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, expect, it, vi } from "vitest";
import settings from "../../../messages/en/settings.json";
import messages from "../../../messages/en/nav.json";
import { PageAlerts, PageAlertBadge, PageAlertList } from "./PageAlerts";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("keeps closed alerts and clears only the destination the player opened", async () => {
  const legislature = "/country/us/legislature";
  const company = "/corporation/8";
  let alerts = [legislature, company].map((page, i) => ({
    type: "bill_vote_open",
    page,
    href: page,
    title: i ? "Sector attack" : "Floor vote",
    message: "",
    id: String(i),
  }));
  const request = vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === "PATCH") {
      expect(_url).toBe("/api/notifications/page-alerts");
      const { ids, page } = JSON.parse(String(init.body));
      expect(page).toBe(legislature);
      expect(ids).toEqual(["0"]);
      alerts = alerts.filter((row) => !ids.includes(row.id));
    }
    return { ok: true, json: async () => ({ alerts }) };
  });
  vi.stubGlobal("fetch", request);
  const view = (pathname: string) => (
    <NextIntlClientProvider locale="en" messages={{ ...messages, ...settings }}>
      <PageAlerts pathname={pathname} enabled corporationId={8}>
        <PageAlertBadge hrefs={[legislature]} />
        <PageAlertBadge hrefs={["/api/corporations/mine"]} />
      </PageAlerts>
    </NextIntlClientProvider>
  );
  const { rerender } = render(view(legislature));
  await screen.findByRole("link", { name: /Floor vote/ });
  expect(screen.queryByText("Sector attack")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Close", exact: true }));
  expect(screen.getAllByLabelText("1 need your response")).toHaveLength(2);
  rerender(view("/profile"));
  rerender(view(legislature));
  fireEvent.click(screen.getByRole("button", { name: "Clear 1 alert" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.getAllByLabelText("1 need your response")).toHaveLength(1);
});

it("clears only checked alerts and leaves the rest available", async () => {
  const alerts = ["Transit bill", "Housing bill"].map((title, i) => ({
    id: String(i),
    type: "bill_vote_open" as const,
    title,
    page: "/country/us/legislature",
    href: "/congress/bills/" + i,
    message: "Voting open",
  }));
  const request = vi.fn().mockResolvedValue({ ok: true });
  vi.stubGlobal("fetch", request);
  const onCleared = vi.fn();
  render(
    <NextIntlClientProvider locale="en" messages={{ ...messages, ...settings }}>
      <PageAlertList alerts={alerts} onCleared={onCleared} />
    </NextIntlClientProvider>
  );
  fireEvent.click(screen.getByRole("checkbox", { name: "Select Housing bill" }));
  fireEvent.click(screen.getByRole("button", { name: "Clear selected (1)" }));
  await waitFor(() => expect(onCleared).toHaveBeenCalledWith(["1"]));
  expect(JSON.parse(request.mock.calls[0][1].body)).toEqual({ ids: ["1"], page: alerts[1].page });
});
