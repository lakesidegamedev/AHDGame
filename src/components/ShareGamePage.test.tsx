/** @vitest-environment happy-dom */
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, fireEvent, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import en from "../../messages/en/nav.json";
import { shareAddress, ShareGamePage } from "./ShareGamePage";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("shares only the named object in its world, retaining the election cycle", () => {
  const live = "https://ahousedividedgame.com";
  const sandbox = "https://sandbox.ahousedividedgame.com";
  expect(
    shareAddress("https://www.ahousedividedgame.com", "/congress/bills/7?inbox=private#vote")
  ).toBe(live + "/congress/bills/7");
  expect(shareAddress(sandbox, "/character/23?tab=account")).toBe(sandbox + "/character/23");
  expect(shareAddress(live, "/politicians/npp/12?tab=deals")).toBe(live + "/politicians/npp/12");
  expect(shareAddress(live, "/corporation/8?tab=portfolio")).toBe(live + "/corporation/8");
  expect(shareAddress(live, "/elections/US-senate-PA-1?cycle=2&focus=secret#seat")).toBe(
    live + "/elections/US-senate-PA-1?cycle=2"
  );
  for (const bad of [
    "/profile",
    "/api/account",
    "//other.test/character/7",
    "/character/..",
    "/corporation/%2f",
    "/character/7/edit",
  ])
    expect(shareAddress(live, bad)).toBeUndefined();
});

function open() {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <ShareGamePage href="/congress/bills/7?inbox=private" />
    </NextIntlClientProvider>
  );
  fireEvent.click(screen.getByText("Share"));
}

it("leaves a selectable address when the clipboard is unavailable", async () => {
  vi.stubGlobal("navigator", { ...navigator, clipboard: undefined });
  open();
  fireEvent.click(screen.getByText("Copy link"));
  expect(await screen.findByText("Select the address above to copy it manually.")).toBeTruthy();
  expect(screen.getByDisplayValue(location.origin + "/congress/bills/7")).toBeTruthy();
});

it("only invokes the system share sheet on request and ignores cancellation", async () => {
  const share = vi.fn().mockRejectedValue(new DOMException("Dismissed", "AbortError"));
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { ...navigator, share, clipboard: { writeText } });
  open();
  expect(share).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Share via…"));
  await waitFor(() =>
    expect(share).toHaveBeenCalledWith({ url: location.origin + "/congress/bills/7" })
  );
  expect(writeText).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Copy link"));
  expect(await screen.findByText("Link copied")).toBeTruthy();
  expect(writeText).toHaveBeenCalledWith(location.origin + "/congress/bills/7");
});
