/** @vitest-environment happy-dom */
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SharedGameLink, sharedPath, takeSharedPage } from "./SharedGameLink";

import { NextIntlClientProvider } from "next-intl";
import en from "../../messages/en/nav.json";
function page(hasSession: boolean) {
  return (
    <NextIntlClientProvider locale="en" messages={en}>
      <SharedGameLink hasSession={hasSession} />
    </NextIntlClientProvider>
  );
}
let path = "/login";
vi.mock("next/navigation", () => ({ usePathname: () => path }));
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  path = "/login";
});

it("limits shared pages to local game routes", () => {
  for (const bad of [
    "/login",
    "//other.test/world",
    "/api/auth/logout",
    "/profile/../logout",
    "/state/%2F..",
    "/settings",
    "/world\\other",
    "https://other.test",
  ])
    expect(sharedPath(bad)).toBeUndefined();
  expect(sharedPath("/actions?state=NY#cost")).toBe("/actions?state=NY#cost");
});

function start() {
  history.replaceState(
    null,
    "",
    "/login#shared=" + encodeURIComponent("/congress/bills/7?tab=2#vote")
  );
  const view = render(page(false));
  expect(location.hash).toBe("");
  return view;
}
it("remembers a single page across setup only after a deliberate choice", async () => {
  const view = start();
  fireEvent.click(await screen.findByText("Sign in and continue"));
  path = "/create-character";
  view.rerender(page(true));
  path = "/profile";
  view.rerender(page(true));
  expect(await screen.findByText("Open page")).toBeTruthy();
  expect(takeSharedPage(Date.now())).toBeUndefined();
});
it("discards cancelled and expired choices", async () => {
  const view = start();
  fireEvent.click(await screen.findByText("Cancel"));
  expect(takeSharedPage(Date.now())).toBeUndefined();
  view.unmount();
  start();
  fireEvent.click(await screen.findByText("Sign in and continue"));
  expect(takeSharedPage(Date.now() + 301000)).toBeUndefined();
});
