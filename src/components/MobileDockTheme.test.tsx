/** @vitest-environment happy-dom */
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MobileDockTheme } from "./MobileDockTheme";

const root = document.documentElement;
const tokens = {
  background: "14141c",
  card: "1d1d2a",
  "card-border": "2a2a3d",
  foreground: "e8e8ee",
  muted: "8f8f9d",
  primary: "4f46e5",
  "primary-foreground": "ffffff",
  "primary-ink": "a5b4fc",
  success: "22c55e",
  error: "ef4444",
};
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  root.removeAttribute("style");
  delete root.dataset.theme;
  delete root.dataset.highContrast;
});

function styles() {
  for (const [key, value] of Object.entries(tokens))
    root.style.setProperty("--" + key, "#" + value);
}

it.each(["Android", "iOS"])(
  "sends the applied %s palette, updates without a reload and detaches",
  async (platform) => {
    const postMessage = vi.fn();
    const ahdDock = { postMessage };
    if (platform === "Android") vi.stubGlobal("ahdDock", ahdDock);
    else vi.stubGlobal("webkit", { messageHandlers: { ahdDock } });
    styles();
    const { unmount } = render(<MobileDockTheme />);
    expect(postMessage).toHaveBeenLastCalledWith(
      "theme-v1:D14141c1d1d2a2a2a3de8e8ee8f8f9d4f46e5ffffffa5b4fc22c55eef4c4d"
    );
    root.style.setProperty("--background", "#FFFFFF");
    root.style.setProperty("--foreground", "#111111");
    root.dataset.theme = "light";
    await waitFor(() => expect(postMessage).toHaveBeenCalledTimes(2));
    expect(postMessage.mock.calls[1][0].startsWith("theme-v1:Lffffff")).toBe(true);
    root.style.setProperty("--muted", "#334455");
    root.dataset.highContrast = "true";
    await waitFor(() => expect(postMessage).toHaveBeenCalledTimes(3));
    expect(postMessage.mock.calls[2][0]).toContain("334455");
    unmount();
    window.dispatchEvent(new Event("ahd:dock-ready"));
    expect(postMessage).toHaveBeenCalledTimes(3);
  }
);

it("waits for complete colors and a connected native listener", () => {
  render(<MobileDockTheme />);
  const postMessage = vi.fn();
  vi.stubGlobal("ahdDock", { postMessage });
  window.dispatchEvent(new Event("ahd:dock-ready"));
  expect(postMessage).not.toHaveBeenCalled();
  styles();
  window.dispatchEvent(new Event("ahd:dock-ready"));
  expect(postMessage).toHaveBeenCalledTimes(1);
});
