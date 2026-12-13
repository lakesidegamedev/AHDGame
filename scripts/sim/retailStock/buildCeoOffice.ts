/**
 * Bundles the interactive Retail CEO Office mockup into one self-contained HTML file.
 *   npx tsx scripts/sim/retailStock/buildCeoOffice.ts --out <file.html>
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { build } from "esbuild";

const repoRoot = path.resolve(__dirname, "../../..");

function page(script: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Retail CEO Office Prototype (A House Divided)</title>
<script src="https://www.gstatic.com/antigravity/web/dev/tailwindcss.min.js"></script>
<style>
  .ctl { background: var(--background, transparent); color: inherit; border: 1px solid var(--border, rgba(127,127,127,0.35)); border-radius: 6px; padding: 3px 8px; font-size: 12px; }
  input[type="range"] { accent-color: var(--primary, #4f46e5); }
  table { border-collapse: collapse; }
  details > summary { list-style: none; }
  details > summary::-webkit-details-marker { display: none; }
</style>
</head>
<body class="bg-[var(--background)] text-[var(--foreground)] antialiased m-0 p-0 text-sm">
<div class="p-3 sm:p-5 space-y-3 max-w-[1320px] mx-auto">
  <header class="rounded-xl border border-[var(--border)] bg-[var(--card)] p-3.5 space-y-2.5">
    <div class="flex flex-wrap items-start justify-between gap-2">
      <div class="min-w-0">
        <div class="text-xs text-[var(--muted-foreground)]">CEO Office · Retail Site (live rules engine)</div>
        <h1 id="corp-title" class="text-base sm:text-lg font-semibold mt-0.5"></h1>
        <div id="header-badges" class="flex flex-wrap gap-1.5 mt-1.5"></div>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <div class="flex flex-wrap gap-1">
          <button type="button" data-preset="walmart">Walmart</button>
          <button type="button" data-preset="wholefoods">Whole Foods</button>
          <button type="button" data-preset="omnicorp">OmniCorp (10 sectors)</button>
        </div>
        <label class="text-xs flex items-center gap-1.5 text-[var(--muted-foreground)]">Market
          <select id="regime" class="ctl">
            <option value="normal">Normal market</option>
            <option value="goods_glut">Consumer goods glut</option>
            <option value="food_drought">Food drought</option>
            <option value="freight_crunch">Freight crunch</option>
          </select>
        </label>
      </div>
    </div>
  </header>

  <div id="kpi-strip" class="grid grid-cols-2 lg:grid-cols-4 gap-2.5"></div>

  <nav class="flex gap-1.5 overflow-x-auto pb-1 border-b border-[var(--border)]" role="tablist">
    <button type="button" data-tab="store">Store Setup</button>
    <button type="button" data-tab="contracts">Supply Contracts <span id="contracts-tab-badge"></span></button>
  </nav>

  <main id="tab-body" class="min-w-0"></main>
</div>
<script>${script.replace(/<\/script/gi, "<\\/script")}</script>
</body>
</html>
`;
}

async function main(): Promise<void> {
  const at = process.argv.indexOf("--out");
  const out = path.resolve(
    at >= 0 && process.argv[at + 1]
      ? process.argv[at + 1]
      : path.join(repoRoot, "tmp", "retail-ceo-office.html")
  );
  const bundle = await build({
    entryPoints: [path.join(__dirname, "ceoOffice", "app.ts")],
    bundle: true,
    format: "iife",
    platform: "browser",
    target: "es2019",
    minify: true,
    write: false,
    alias: { "@": path.join(repoRoot, "src") },
    logLevel: "warning",
  });
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, page(bundle.outputFiles[0].text));
  console.log(
    `Wrote ${out} (${Math.round(bundle.outputFiles[0].text.length / 1024)} KB of script)`
  );
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
