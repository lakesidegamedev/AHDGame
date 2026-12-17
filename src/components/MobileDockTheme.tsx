"use client";

import { useEffect } from "react";

type Dock = { postMessage: (value: string) => void };
type AppWindow = Window & {
  ahdDock?: Dock;
  webkit?: { messageHandlers?: { ahdDock?: Dock } };
};

// Keep the wire format fixed. Only opaque sRGB colors leave the document.
const tokens = [
  "background",
  "card",
  "card-border",
  "foreground",
  "muted",
  "primary",
  "primary-foreground",
  "primary-ink",
  "success",
  "error",
] as const;

function color(value: string) {
  const hex = value.slice(1).toLowerCase();
  if (
    value.startsWith("#") &&
    hex.length === 6 &&
    [...hex].every((c) => "0123456789abcdef".includes(c))
  )
    return hex;
  // High contrast uses color-mix. Let the browser resolve it in sRGB.
  if (!value || !CSS.supports("color", value)) return;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const context = canvas.getContext("2d");
  if (!context) return;
  context.fillStyle = value;
  context.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
  if (a === 255) return [r, g, b].map((n) => n.toString(16).padStart(2, "0")).join("");
}

function luminance(hex: string) {
  const [r, g, b] = [0, 2, 4].map((i) => {
    const n = parseInt(hex.slice(i, i + 2), 16) / 255;
    return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

// Gains and losses use small type in the status strip. Some site palettes
// need a little more contrast on the card than on the page background.
function statusInk(ink: string, card: string, text: string) {
  const bg = luminance(card);
  for (let step = 0; step <= 20; step++) {
    const shade = [0, 2, 4]
      .map((i) => {
        const from = parseInt(ink.slice(i, i + 2), 16);
        const to = parseInt(text.slice(i, i + 2), 16);
        return Math.round(from + ((to - from) * step) / 20)
          .toString(16)
          .padStart(2, "0");
      })
      .join("");
    const fg = luminance(shade);
    if ((Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05) >= 4.5) return shade;
  }
  return text;
}

export function dockThemeMessage(style: CSSStyleDeclaration) {
  const colors: string[] = [];
  for (const token of tokens) {
    const hex = color(style.getPropertyValue("--" + token).trim());
    if (!hex) return;
    colors.push(hex);
  }
  for (const i of [8, 9]) colors[i] = statusInk(colors[i], colors[1], colors[3]);
  const light = luminance(colors[0]) > luminance(colors[3]);
  return "theme-v1:" + (light ? "L" : "D") + colors.join("");
}

// The site owns theme selection, including account overrides and excluded pages.
// Send the applied colors only when they change. Older clients ignore this event.
export function MobileDockTheme() {
  useEffect(() => {
    const app = window as AppWindow;
    const root = document.documentElement;
    let last: string | undefined;
    function sync() {
      const bridge = app.ahdDock ?? app.webkit?.messageHandlers?.ahdDock;
      if (!bridge) return;
      try {
        const message = dockThemeMessage(getComputedStyle(root));
        if (message && message !== last) {
          bridge.postMessage(message);
          last = message;
        }
      } catch {
        // Navigation can detach the native listener before React unmounts.
      }
    }
    function reconnect() {
      last = undefined;
      sync();
    }
    const observer = new MutationObserver(sync);
    observer.observe(root, {
      attributes: true,
      attributeFilter: ["data-theme", "data-high-contrast"],
    });
    window.addEventListener("pageshow", reconnect);
    window.addEventListener("ahd:dock-ready", reconnect);
    sync();
    return () => {
      observer.disconnect();
      window.removeEventListener("pageshow", reconnect);
      window.removeEventListener("ahd:dock-ready", reconnect);
    };
  }, []);
  return null;
}
