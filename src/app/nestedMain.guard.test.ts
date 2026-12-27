import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// RootLayout already wraps `{children}` in `<main id="main-content">`.
// Rendering another `<main>` inside a page or component fails Lighthouse's
// `landmark-no-duplicate-main` and `landmark-main-is-top-level` audits.
const ALLOWED_FILES = new Set([
  "src/app/layout.tsx",
  // Excluded from this overhaul track.
  "src/app/actions/suggestions/page.tsx",
  // Comment-only references to the layout's `<main>`.
  "src/app/_landing-v2/SandboxHome.tsx",
  "src/components/shell/ShellOverlays.tsx",
  "src/components/shell/ShellOverlaysFull.tsx",
]);

function walkTsx(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (
        entry.name === "node_modules" ||
        entry.name === ".next" ||
        entry.name === "admin" ||
        entry.name === "__tests__"
      ) {
        continue;
      }
      out.push(...walkTsx(full));
    } else if (
      entry.name.endsWith(".tsx") &&
      !entry.name.endsWith(".test.tsx") &&
      !entry.name.endsWith(".spec.tsx")
    ) {
      out.push(full);
    }
  }
  return out;
}

describe("single <main> landmark guard", () => {
  it("prevents nested <main> elements outside src/app/layout.tsx", () => {
    const offenders: string[] = [];
    for (const file of walkTsx("src")) {
      const normalized = file.split("\\").join("/");
      if (ALLOWED_FILES.has(normalized)) continue;
      const content = readFileSync(file, "utf8");
      if (
        content.includes("<main>") ||
        content.includes("<main ") ||
        content.includes("<main\n") ||
        content.includes("</main>")
      ) {
        offenders.push(normalized);
      }
    }
    expect(offenders).toEqual([]);
  });
});
