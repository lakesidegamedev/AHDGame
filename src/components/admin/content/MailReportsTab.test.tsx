// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MailReportsTab } from "./MailReportsTab";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("discloses report details independently of the character and conversation links", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        reports: [
          {
            _id: "report-1",
            status: "pending",
            createdAt: "2026-12-15T10:00:00Z",
            adminNote: "Review the full conversation.",
            mail: {
              subject: "Trade discussion",
              fromCharacterName: "Sender",
              fromCharacterSequentialId: 7,
              toCharacterName: "Recipient",
              toCharacterSequentialId: 8,
            },
          },
        ],
      }),
    })
  );
  render(<MailReportsTab />);

  const disclosure = await screen.findByRole("button", {
    name: (name) => name.includes("Trade discussion"),
  });
  const details = document.getElementById(disclosure.getAttribute("aria-controls")!);
  expect(details?.hidden).toBe(true);
  expect(disclosure.getAttribute("aria-expanded")).toBe("false");
  expect(within(disclosure).queryAllByRole("link")).toHaveLength(0);

  const sender = screen.getByRole("link", { name: "Sender" });
  const recipient = screen.getByRole("link", { name: "Recipient" });
  expect(sender.parentElement).toBe(disclosure.parentElement);
  expect(recipient.parentElement).toBe(disclosure.parentElement);
  expect(sender.getAttribute("href")).toBe("/character/7");
  expect(recipient.getAttribute("href")).toBe("/character/8");
  const conversation = screen.getByRole("link", { name: "View conversation ↗" });
  expect(conversation.getAttribute("href")).toBe("/control/support/mail-reports/report-1");

  fireEvent.click(disclosure);
  expect(disclosure.getAttribute("aria-expanded")).toBe("true");
  expect(details?.hidden).toBe(false);
  expect(screen.getByText("Review the full conversation.", { exact: false })).toBeTruthy();
  fireEvent.click(disclosure);
  expect(disclosure.getAttribute("aria-expanded")).toBe("false");
  expect(details?.hidden).toBe(true);
});
