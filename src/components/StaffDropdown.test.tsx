/**
 * @vitest-environment happy-dom
 */
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render as rtlRender, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { StaffDropdown } from "./StaffDropdown";
import enNav from "../../messages/en/nav.json";

function render(ui: React.ReactElement) {
  return rtlRender(
    <NextIntlClientProvider locale="en" messages={enNav}>
      {ui}
    </NextIntlClientProvider>
  );
}

vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    className,
    role,
    onClick,
  }: {
    children: React.ReactNode;
    href: string;
    className?: string;
    role?: string;
    onClick?: () => void;
  }) => (
    <a href={href} className={className} role={role} onClick={onClick}>
      {children}
    </a>
  ),
}));

async function openStaffMenu() {
  fireEvent.click(screen.getByRole("button", { name: /staff/i }));
  await screen.findByRole("menuitem", { name: "Control Panel" });
}

describe("StaffDropdown singleplayer owner entry", () => {
  it("links the owner to /singleplayer/admin", async () => {
    render(<StaffDropdown isAdmin isSingleplayerOwner />);
    await openStaffMenu();
    const entry = screen.getByRole("menuitem", { name: "Local World" });
    expect(entry.getAttribute("href")).toBe("/singleplayer/admin");
  });

  it("hides the entry from a multiplayer admin", async () => {
    render(<StaffDropdown isAdmin />);
    await openStaffMenu();
    expect(screen.queryByRole("menuitem", { name: "Local World" })).toBeNull();
    // Hosted console links are unaffected.
    expect(screen.getByRole("menuitem", { name: "Control Panel" })).toBeTruthy();
  });

  it("portals the open panel out of the navbar so a sibling menu cannot cover it", async () => {
    render(<StaffDropdown isAdmin />);
    await openStaffMenu();
    const panel = document.querySelector('[data-nav-dropdown="true"]');
    expect(panel).toBeTruthy();
    // Portaled to body at z-[70]: while the panel sat inside the sticky z-50
    // navbar, other menus painted over it and hid Control Panel.
    expect(panel!.parentElement).toBe(document.body);
  });

  it("renders nothing for a singleplayer guest without owner status", () => {
    const { container } = render(<StaffDropdown />);
    expect(container.firstChild).toBeNull();
  });
});
