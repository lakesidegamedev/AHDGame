/** @vitest-environment happy-dom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, expect, it, vi } from "vitest";
import messages from "../../../messages/en/nav.json";
import { PageAlerts, PageAlertBadge } from "./PageAlerts";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("keeps closed alerts and clears only the destination the player opened", async () => {
  const legislature = "/country/us/legislature";
  const company = "/corporation/8";
  let alerts = [legislature, company].map((page, i) => ({
    page,
    href: page,
    title: i ? "Sector attack" : "Floor vote",
    message: "",
    id: String(i),
  }));
  const request = vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === "PATCH") {
      const { ids } = JSON.parse(String(init.body));
      expect(ids).toEqual(["0"]);
      alerts = alerts.filter((row) => !ids.includes(row.id));
    }
    return { ok: true, json: async () => ({ alerts }) };
  });
  vi.stubGlobal("fetch", request);
  const view = (pathname: string) => (
    <NextIntlClientProvider locale="en" messages={messages}>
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
