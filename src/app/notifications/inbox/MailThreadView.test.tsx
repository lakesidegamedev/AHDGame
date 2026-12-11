/** @vitest-environment happy-dom */
import { render, screen, cleanup } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { InboxItem } from "@/lib/inbox/inboxItem";
import { MailThreadView } from "./MailThreadView";

const mail: InboxItem = {
  id: "thread",
  kind: "mail",
  category: "party",
  label: "Direct mail",
  urgency: "social",
  unread: false,
  action: false,
  createdAt: "2026-01-01T00:00:00Z",
  time: "now",
  title: "Hello",
  body: "Hello",
  counterpartName: "Sender",
};

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(cleanup);

it("links the correspondent to their character profile", () => {
  render(
    <MailThreadView
      item={{ ...mail, counterpartId: "507f1f77bcf86cd799439011" }}
      onArchive={vi.fn()}
    />
  );
  expect(screen.getByRole("link", { name: "Sender" }).getAttribute("href")).toBe(
    "/character/507f1f77bcf86cd799439011"
  );
});

it("shows system mail names without a profile link", () => {
  render(
    <MailThreadView item={{ ...mail, counterpartName: "Forex Market" }} onArchive={vi.fn()} />
  );
  expect(screen.getByText("Forex Market")).toBeTruthy();
  expect(screen.queryByRole("link", { name: "Forex Market" })).toBeNull();
});
