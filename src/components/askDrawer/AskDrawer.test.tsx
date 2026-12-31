// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

const auth = {
  user: null as null | Record<string, unknown>,
  navData: null as null | Record<string, unknown>,
};
let pathname = "/corporation/1";
vi.mock("@/contexts/AuthDataContext", () => ({
  useOptionalAuthMe: () => ({ user: auth.user, navData: auth.navData, loading: false }),
  useRefetchNav: () => () => undefined,
}));
vi.mock("next/navigation", () => ({ usePathname: () => pathname }));
vi.mock("@/components/askDrawer/AskDrawerPanel", () => ({ AskDrawerPanel: () => null }));
vi.mock("@/components/sidebarWidgets/ExperimentalSideTray", () => ({
  ExperimentalSideTray: ({ side, andyHidden }: { side: string; andyHidden: boolean }) => (
    <div data-testid="side-tray" data-side={side} data-andy-hidden={String(andyHidden)} />
  ),
}));

import { AskDrawer, keyboardInset, visibleArea } from "./AskDrawer";

describe("AskDrawer", () => {
  beforeEach(() => {
    auth.user = null;
    auth.navData = null;
    pathname = "/corporation/1";
  });

  const edgeTab = () =>
    screen.getAllByRole("button", { name: "Open Ask Andy" }).find((b) => !b.dataset.askFab)!;

  it("stays hidden for signed-out visitors", () => {
    const { container } = render(<AskDrawer />);
    expect(container.innerHTML).toBe("");
  });

  it("shows for every signed-in player, experimental features or not", () => {
    auth.user = { experimentalFeatures: false };
    render(<AskDrawer />);
    expect(screen.getAllByRole("button", { name: "Open Ask Andy" })).toHaveLength(2);
  });

  it("moves experimental players with a character into the side tray, Andy included", async () => {
    auth.user = { experimentalFeatures: true, askDrawerSide: "left", askDrawerHidden: true };
    auth.navData = { hasCharacter: true };
    render(<AskDrawer />);
    const tray = await screen.findByTestId("side-tray");
    expect(tray.dataset.side).toBe("left");
    expect(tray.dataset.andyHidden).toBe("true");
    expect(screen.queryByRole("button", { name: "Open Ask Andy" })).toBeNull();
  });

  it("stays hidden on pages without the site chrome", () => {
    auth.user = {};
    pathname = "/login";
    const { container } = render(<AskDrawer />);
    expect(container.innerHTML).toBe("");
  });

  it("stays hidden inside the AHDClient mobile app shell", () => {
    auth.user = {};
    document.documentElement.dataset.storeApp = "true";
    try {
      const { container } = render(<AskDrawer />);
      expect(container.innerHTML).toBe("");
    } finally {
      delete document.documentElement.dataset.storeApp;
    }
  });

  it("stays hidden on the full Andy page", () => {
    auth.user = {};
    pathname = "/andy";
    const { container } = render(<AskDrawer />);
    expect(container.innerHTML).toBe("");
  });

  it("shows the tab on the chosen side", () => {
    auth.user = { askDrawerSide: "left" };
    render(<AskDrawer />);
    expect(edgeTab().className).toContain("left-0");
  });

  it("defaults to the right edge", () => {
    auth.user = {};
    render(<AskDrawer />);
    expect(edgeTab().className).toContain("right-0");
  });

  it("gives phones a floating Andy button and desktops the edge tab", () => {
    auth.user = {};
    render(<AskDrawer />);
    const fab = document.querySelector("[data-ask-fab]") as HTMLElement;
    expect(fab.className).toContain("sm:hidden");
    expect(fab.className).toContain("h-14");
    expect(fab.querySelector("[data-andy-avatar]")).toBeTruthy();
    expect(fab.className).toContain("var(--status-bar-height,0px)");
    expect(edgeTab().className).toContain("hidden");
    expect(edgeTab().className).toContain("sm:block");
  });

  it("opens full width on phones and capped on wider screens", () => {
    auth.user = {};
    render(<AskDrawer />);
    fireEvent.click(document.querySelector("[data-ask-fab]") as HTMLElement);
    const aside = document.querySelector("aside[aria-label='Ask']") as HTMLElement;
    expect(aside.className).toContain("w-full");
    expect(aside.className).toContain("sm:max-w-[420px]");
    expect(aside.getAttribute("aria-hidden")).toBe("false");
  });

  it("opens below the top nav and runs to the bottom of the viewport", () => {
    auth.user = {};
    const nav = document.createElement("nav");
    nav.setAttribute("data-site-navbar", "");
    // Mid slide-in the nav's on-screen box is above the viewport; its layout height is not.
    nav.getBoundingClientRect = () => ({ top: -61, bottom: 0, height: 61 }) as DOMRect;
    Object.defineProperty(nav, "offsetHeight", { value: 61 });
    document.body.appendChild(nav);
    try {
      render(<AskDrawer />);
      fireEvent.click(edgeTab());
      const aside = document.querySelector("aside[aria-label='Ask']") as HTMLElement;
      expect(aside.style.top).toBe("61px");
      expect(aside.style.bottom).toBe("0px");
    } finally {
      nav.remove();
    }
  });
});

describe("phone sheet", () => {
  const original = window.matchMedia;
  beforeEach(() => {
    auth.user = {};
    pathname = "/corporation/1";
    window.matchMedia = ((query: string) => ({
      matches: query.includes("max-width"),
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    })) as unknown as typeof window.matchMedia;
  });
  afterEach(() => {
    window.matchMedia = original;
  });

  it("covers the whole screen, nav included, and slides up from the bottom", () => {
    render(<AskDrawer />);
    const aside = document.querySelector("aside[aria-label='Ask']") as HTMLElement;
    expect(aside.dataset.askSheet).toBe("phone");
    expect(aside.className).toContain("translate-y-full");
    expect(aside.className).toContain("z-[60]");
    fireEvent.click(document.querySelector("[data-ask-fab]") as HTMLElement);
    expect(aside.className).toContain("translate-y-0");
    expect(aside.style.top).toBe("0px");
  });
});

describe("visibleArea", () => {
  it("follows the visual viewport when the keyboard pans the page", () => {
    expect(visibleArea(800, { height: 450, offsetTop: 120 })).toEqual({ top: 120, height: 450 });
  });

  it("is the full layout viewport without a visual viewport", () => {
    expect(visibleArea(800, null)).toEqual({ top: 0, height: 800 });
  });
});

describe("keyboardInset", () => {
  it("is the part of the layout viewport the on-screen keyboard covers", () => {
    expect(keyboardInset(800, { height: 500, offsetTop: 0 })).toBe(300);
    expect(keyboardInset(800, { height: 500, offsetTop: 40 })).toBe(260);
  });

  it("is zero with no keyboard or no visual viewport", () => {
    expect(keyboardInset(800, { height: 800, offsetTop: 0 })).toBe(0);
    expect(keyboardInset(800, null)).toBe(0);
  });
});
