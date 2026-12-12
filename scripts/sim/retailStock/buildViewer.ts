/**
 * Bundles the retail stock viewer into one self-contained HTML file.
 *   npx tsx scripts/sim/retailStock/buildViewer.ts --out <file.html>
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
<title>Retail with stock: scenario viewer (A House Divided)</title>
<script src="https://www.gstatic.com/antigravity/web/dev/tailwindcss.min.js"></script>
<style>
  .ctl { background: var(--background, transparent); color: inherit; border: 1px solid var(--border, rgba(127,127,127,0.35)); border-radius: 6px; padding: 1px 4px; font-size: 12px; max-width: 11rem; }
  .ctl:disabled { opacity: 0.5; }
  input[type="range"] { accent-color: var(--primary, #4f8cff); }
  table { border-collapse: collapse; }
</style>
</head>
<body class="bg-[var(--background)] text-[var(--foreground)] antialiased m-0 p-0 text-sm">
<div class="p-3 sm:p-4 space-y-3 max-w-[1500px] mx-auto">
  <header class="flex flex-wrap items-center justify-between gap-2">
    <div class="min-w-0">
      <h1 class="text-base sm:text-lg font-semibold">Retail with stock: scenario viewer</h1>
      <p class="text-xs text-[var(--muted-foreground)]">Store cards show profit over the whole run. Stores buy wholesale, hold stock and sell to households. Every number below comes from the same rules and tests as the game code.</p>
    </div>
    <div class="flex flex-wrap items-center gap-2 text-xs">
      <select id="scenario" class="ctl !max-w-none !text-sm"></select>
      <button id="reset" class="px-2 py-1 rounded-md border border-[var(--border)]">Reset</button>
      <button id="toggle-controls" class="px-2 py-1 rounded-md border border-[var(--border)] lg:hidden">Controls</button>
    </div>
  </header>
  <p id="scenario-desc" class="text-sm rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-2"></p>
  <div class="grid grid-cols-1 lg:grid-cols-[300px_minmax(0,1fr)] gap-3">
    <aside id="controls" class="hidden lg:block space-y-3 min-w-0">
      <section class="rounded-lg border border-[var(--border)] bg-[var(--card)] p-3 space-y-2">
        <h2 class="text-xs font-semibold uppercase tracking-wide text-[var(--muted-foreground)]">Households</h2>
        <label class="block text-xs">Lost buying without a store <span id="friction-out" class="float-right tabular-nums"></span>
          <input id="friction" type="range" min="0.05" max="0.5" step="0.01" class="w-full" /></label>
        <label class="block text-xs">Price sensitivity between stores <span id="elasticity-out" class="float-right tabular-nums"></span>
          <input id="elasticity" type="range" min="3" max="14" step="0.5" class="w-full" /></label>
        <label class="block text-xs">Weight of one-stop shopping <span id="trip-out" class="float-right tabular-nums"></span>
          <input id="trip" type="range" min="0" max="1.5" step="0.05" class="w-full" /></label>
        <label class="flex items-center justify-between text-xs">Remember stock-outs and sales<input id="loyalty" type="checkbox" /></label>
      </section>
      <section id="transition-box" class="hidden rounded-lg border border-[var(--border)] bg-[var(--card)] p-3 space-y-2">
        <h2 class="text-xs font-semibold uppercase tracking-wide text-[var(--muted-foreground)]">Rollout phase-in</h2>
        <label class="block text-xs">Phase-in duration <span id="phase-turns-out" class="float-right tabular-nums"></span>
          <input id="phase-turns" type="range" min="1" max="96" step="1" class="w-full" /></label>
        <div id="phase-presets" class="flex flex-wrap gap-1 text-xs">
          <button type="button" data-phase="1" class="px-2 py-0.5 rounded border border-[var(--border)]">Cold flip (1t)</button>
          <button type="button" data-phase="48" class="px-2 py-0.5 rounded border border-[var(--border)]">48t</button>
          <button type="button" data-phase="72" class="px-2 py-0.5 rounded border border-[var(--border)]">72t</button>
          <button type="button" data-phase="96" class="px-2 py-0.5 rounded border border-[var(--border)]">96t</button>
        </div>
        <p class="text-xs text-[var(--muted-foreground)]">Idle fixed costs stay at 0% for the first quarter of the window so overbuilt corps can mothball.</p>
      </section>
      <section class="space-y-2">
        <h2 class="text-xs font-semibold uppercase tracking-wide text-[var(--muted-foreground)] px-1">Stores</h2>
        <div id="stores" class="space-y-2"></div>
      </section>
    </aside>
    <main class="space-y-3 min-w-0">
      <div id="summary" class="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-2"></div>
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div id="good-tabs" class="flex gap-1 overflow-x-auto whitespace-nowrap"></div>
        <label class="text-xs flex items-center gap-2">State<select id="state" class="ctl"></select></label>
      </div>
      <div class="grid grid-cols-1 xl:grid-cols-2 gap-3">
        <section class="rounded-lg border border-[var(--border)] bg-[var(--card)] p-3 min-w-0">
          <h3 class="font-medium">Shelf price vs wholesale and buying direct</h3>
          <div id="legend-price" class="text-xs text-[var(--muted-foreground)] my-1"></div>
          <div id="chart-price" data-chart class="w-full"></div>
        </section>
        <section class="rounded-lg border border-[var(--border)] bg-[var(--card)] p-3 min-w-0">
          <h3 class="font-medium">Where the state's household budget went</h3>
          <div id="legend-share" class="text-xs text-[var(--muted-foreground)] my-1"></div>
          <div id="chart-share" data-chart class="w-full"></div>
        </section>
        <section class="rounded-lg border border-[var(--border)] bg-[var(--card)] p-3 min-w-0">
          <h3 class="font-medium">Store profit per turn</h3>
          <div id="legend-profit" class="text-xs text-[var(--muted-foreground)] my-1"></div>
          <div id="chart-profit" data-chart class="w-full"></div>
        </section>
        <section class="rounded-lg border border-[var(--border)] bg-[var(--card)] p-3 min-w-0">
          <h3 class="font-medium">Stock on the shelf, in turns of expected sales</h3>
          <div class="text-xs text-[var(--muted-foreground)] my-1">Deep stock smooths shortages and gets caught in gluts.</div>
          <div id="chart-cover" data-chart class="w-full"></div>
        </section>
        <section class="rounded-lg border border-[var(--border)] bg-[var(--card)] p-3 min-w-0">
          <h3 class="font-medium">Shopper trust (home state)</h3>
          <div class="text-xs text-[var(--muted-foreground)] my-1">Drops when shelves run empty, recovers a third of the gap each turn.</div>
          <div id="chart-goodwill" data-chart class="w-full"></div>
        </section>
        <section class="rounded-lg border border-[var(--border)] bg-[var(--card)] p-3 min-w-0">
          <h3 class="font-medium">Units households in the state received</h3>
          <div class="text-xs text-[var(--muted-foreground)] my-1">From stores plus buying direct.</div>
          <div id="chart-units" data-chart class="w-full"></div>
        </section>
        <section class="rounded-lg border border-[var(--border)] bg-[var(--card)] p-3 min-w-0">
          <h3 class="font-medium" id="title-freight">Logistics &amp; freight demand from retail</h3>
          <div id="legend-freight" class="text-xs text-[var(--muted-foreground)] my-1"></div>
          <div id="chart-freight" data-chart class="w-full"></div>
        </section>
        <section class="rounded-lg border border-[var(--border)] bg-[var(--card)] p-3 min-w-0">
          <h3 class="font-medium" id="title-extra">Wholesale restock orders</h3>
          <div id="legend-extra" class="text-xs text-[var(--muted-foreground)] my-1"></div>
          <div id="chart-extra" data-chart class="w-full"></div>
        </section>
      </div>
      <section class="rounded-lg border border-[var(--border)] bg-[var(--card)] p-3 space-y-2 min-w-0">
        <div class="flex flex-wrap items-center gap-3">
          <h3 class="font-medium" id="turn-label">Turn</h3>
          <input id="turn" type="range" min="0" step="1" class="flex-1 min-w-[160px]" />
          <span class="text-xs text-[var(--muted-foreground)]">Hover any chart to move the turn.</span>
        </div>
        <p id="turn-facts" class="text-xs text-[var(--muted-foreground)]"></p>
        <div class="grid grid-cols-1 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] gap-4">
          <div class="overflow-x-auto">
            <table class="w-full text-xs">
              <thead class="text-[var(--muted-foreground)]"><tr>
                <th class="text-left font-normal py-1">Store</th><th class="text-right font-normal">Price</th><th class="text-right font-normal">Sales</th><th class="text-right font-normal">Cost of goods</th><th class="text-right font-normal">Spoiled</th><th class="text-right font-normal">Running</th><th class="text-right font-normal">Freight</th><th class="text-right font-normal">Profit</th><th class="text-right font-normal">Stock value</th>
              </tr></thead>
              <tbody id="ledger-stores"></tbody>
            </table>
          </div>
          <div class="overflow-x-auto">
            <table class="w-full text-xs"><tbody id="ledger-channel"></tbody></table>
          </div>
        </div>
      </section>
    </main>
  </div>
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
      : path.join(repoRoot, "tmp", "retail-stock-viewer.html")
  );
  const bundle = await build({
    entryPoints: [path.join(__dirname, "viewer", "app.ts")],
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
