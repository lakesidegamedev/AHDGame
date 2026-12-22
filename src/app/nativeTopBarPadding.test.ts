import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));

describe("native top bar page padding", () => {
  it("marks the document and reserves room for the native iOS top bar", () => {
    const layout = readFileSync(join(here, "layout.tsx"), "utf8");
    const css = readFileSync(join(here, "globals.css"), "utf8");
    expect(layout).toContain('data-native-topbar={nativeTopBar ? "true" : undefined}');
    expect(css).toMatch(/html\[data-native-topbar="true"\] main#main-content\s*\{/);
    expect(css).toContain(
      "padding-top: var(--native-topbar-height, calc(env(safe-area-inset-top, 0px) + 72px));"
    );
  });
});
