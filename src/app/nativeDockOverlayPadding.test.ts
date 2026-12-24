import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * The phone app (AHDClient 2.10+) draws its own bottom dock over the webview
 * and publishes its height as `--native-dock-height`. Page content reserves
 * it, but full-screen overlays sit on `fixed inset-0` and used to ignore it,
 * leaving footer buttons behind the dock (ticket #2046).
 */
describe("native bottom dock overlay padding", () => {
  it("reserves the native dock under the full-screen corporation dialog", () => {
    const css = readFileSync(join(root, "app/globals.css"), "utf8");
    const block = css.match(/\.corporation-dialog\s*\{[\s\S]*?\n\}/)?.[0] ?? "";
    expect(block).toContain("padding-bottom: calc(");
    expect(block).toContain("var(--native-dock-height, 0px)");
  });

  it("keeps shared Modal dialogs above the native dock", () => {
    const modal = readFileSync(join(root, "components/ui/Modal.tsx"), "utf8");
    const matches = modal.match(/pb-\[max\([^\]]*var\(--native-dock-height,0px\)[^\]]*\)\]/g) ?? [];
    expect(matches.length).toBeGreaterThanOrEqual(2);
  });

  it("lifts bottom sheets above the native dock", () => {
    const sheet = readFileSync(
      join(root, "app/commodity/[type]/components/CommodityCountryStatCard.tsx"),
      "utf8"
    );
    expect(sheet).toContain("flex items-end pb-[var(--native-dock-height,0px)]");
    const drawer = readFileSync(
      join(root, "components/corporation/groups/GroupMandateDrawer.tsx"),
      "utf8"
    );
    expect(drawer).toContain("pb-[var(--native-dock-height,0px)]");
  });
});
