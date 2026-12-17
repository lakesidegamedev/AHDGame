import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "fs";
import { join, sep } from "path";

/**
 * THE CAPACITY-PRICING GUARD.
 *
 * Capacity is priced at the revenue-per-unit of the strategy it will run, so
 * `capacityPricePerUnit` and `computeBuildCost` both take a `strategyId`. The
 * type system already forces a value to be PASSED — both parameters are
 * required — but it cannot force the RIGHT value, and `null` is a legal answer
 * that silently reinstates the old sector-type-default pricing.
 *
 * That is the whole defect this file exists to prevent returning: the build
 * price read the type's default mix while revenue read the sector's actual
 * strategy, a 326.9x gap for `extraction`/`rare_earth_mining` that let a plant
 * repay its capex in 0.22 turns instead of 72.
 *
 * So every call site is registered here with the strategy it passes and why.
 * `null` is legitimate when a sector is founded on the sector-type default,
 * or when its priced units were derived from that default. A founding quote
 * with an explicit strategy must price and size the plant using that strategy.
 * New or changed call sites fail until their strategy choice is registered.
 *
 * It is deliberately a REGISTRY plus a repo grep rather than a type-level rule:
 * `string | null` cannot distinguish "the default, deliberately" from "I did
 * not think about it".
 */

type Expectation = "sector" | "null-greenfield" | "null-derived" | "founding-strategy";

/**
 * Each file records its call count and strategy source.
 * "sector" prices an existing sector at its own strategy.
 * "null-greenfield" prices a new sector founded on the default.
 * "null-derived" prices units derived from the same default mix.
 * "founding-strategy" forwards the selected strategy or the default.
 */
const REGISTRY: Record<string, { count: number; expect: Expectation; why: string }> = {
  "src/lib/corporations/rules/capacityEconomy.ts": {
    count: 1,
    expect: "sector",
    why: "computeBuildCost forwards its own required strategyId to capacityPricePerUnit.",
  },
  "src/lib/remediation/defects/AHD-whole-plants-conversion.ts": {
    count: 1,
    expect: "sector",
    why: "The whole-plants conversion's list-price fallback values a sector's own existing part-plant, so it reads that sector's strategy.",
  },
  "src/lib/corporations/sectorProfitBasis.ts": {
    count: 1,
    expect: "sector",
    why: "The list-price fallback for a sector's owned capacity must read the same strategy its nameplate revenue does.",
  },
  "src/lib/corporations/investment/rules/openingBalance.ts": {
    count: 1,
    expect: "sector",
    why: "The reset scenario prices the exact standard recipe used for its capacity and operating outputs.",
  },
  "src/lib/corporations/commands/sectorOperations/buildCapacity.ts": {
    count: 1,
    expect: "sector",
    why: "The player build command. This is the site the exploit was bought through.",
  },
  "src/lib/corporations/rules/marketEntry.ts": {
    count: 1,
    expect: "founding-strategy",
    why: "The founding quote prices the chosen strategy, or the sector default when no strategy is selected.",
  },
  "src/lib/corporations/queries/sectorDetailPlants.ts": {
    count: 2,
    expect: "sector",
    why: "The build quote a player is shown. Must equal what buildCapacity charges.",
  },
  "src/lib/economy/soe.ts": {
    count: 1,
    expect: "sector",
    why: "SOE capacity replacement cost, priced per existing sector.",
  },
  "src/lib/market/plantsTransition.ts": {
    count: 1,
    expect: "sector",
    why: "Flip-turn growth credit converts accrued spend into capacity for an existing sector.",
  },
  "src/lib/nationalization/nationalizeSectorWide.ts": {
    count: 1,
    expect: "null-derived",
    why: "Units come from computeSectorImpliedUnits at a null strategy; both legs must use the same mix.",
  },
  "src/lib/nationalization/soeOperations.ts": {
    count: 2,
    expect: "sector",
    why: "SOE directed-capex and the shortage-led growth planner both price capacity in existing sectors at their own strategy.",
  },
  "src/lib/turn/commandEconomyTurn.ts": {
    count: 1,
    expect: "sector",
    why: "Directed credit buys capacity in existing sectors at the standing list price.",
  },
  "src/lib/turn/corporation/sectorBuildQueueTurn.ts": {
    count: 1,
    expect: "sector",
    why: "Prices the flip-turn growth credit for an existing sector.",
  },
  "src/lib/turn/npp/corpDecisionFounding.ts": {
    count: 1,
    expect: "sector",
    why: "The NPP greenfield founding quote prices the chosen foundingStrategyId (or sector default when none is chosen).",
  },
  "src/lib/turn/npp/corpDecisionReinvestment.ts": {
    count: 3,
    expect: "sector",
    why: "Three growth quotes on existing NPP sectors (per-unit, reinvestment, and cash-fit resize).",
  },
};

/** Call sites that legitimately pass `null` even though their file is 'sector'. */
const PER_CALL_NULL_EXCEPTIONS: Record<string, number> = {};

const ROOT = join(__dirname, "..", "..", "..");
const SRC = join(ROOT, "src");
const CALL = /\b(?:capacityPricePerUnit|computeBuildCost)\s*\(/g;

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(full);
  }
  return out;
}

/**
 * Blank out comments and string literals, preserving offsets and line count.
 *
 * Without this the scan matches prose: `expand-suggestions/route.ts` carries a
 * comment reading "computeBuildCost({ founding: true })", which registered as a
 * second, strategy-less call site that does not exist. Replacing with spaces
 * rather than deleting keeps every index valid for `argsAt`.
 *
 * TEMPLATE LITERALS keep their `${...}` interpolations, and only their literal
 * text is blanked. Blanking a template wholesale would hide a real call written
 * inside an interpolation — a false NEGATIVE, which for a safety net is the bad
 * direction to err in. The cost of the split handling is that a template whose
 * literal text happens to contain "capacityPricePerUnit(" would still be
 * skipped, which is correct: that is prose, not a call.
 */
function stripCommentsAndStrings(src: string): string {
  const out = src.split("");
  let i = 0;
  const blank = (from: number, to: number) => {
    for (let k = from; k < to && k < out.length; k++) if (out[k] !== "\n") out[k] = " ";
  };
  while (i < src.length) {
    const two = src.slice(i, i + 2);
    if (two === "//") {
      const end = src.indexOf("\n", i);
      blank(i, end === -1 ? src.length : end);
      i = end === -1 ? src.length : end;
    } else if (two === "/*") {
      const end = src.indexOf("*/", i + 2);
      blank(i, end === -1 ? src.length : end + 2);
      i = end === -1 ? src.length : end + 2;
    } else if (src[i] === '"' || src[i] === "'") {
      const quote = src[i];
      let k = i + 1;
      while (k < src.length && src[k] !== quote) k += src[k] === "\\" ? 2 : 1;
      blank(i + 1, k);
      i = k + 1;
    } else if (src[i] === "`") {
      // Walk the template, blanking literal runs and stepping OVER `${...}`.
      let k = i + 1;
      let runStart = k;
      while (k < src.length && src[k] !== "`") {
        if (src[k] === "\\") {
          k += 2;
          continue;
        }
        if (src[k] === "$" && src[k + 1] === "{") {
          blank(runStart, k);
          let depth = 1;
          k += 2;
          while (k < src.length && depth > 0) {
            if (src[k] === "{") depth++;
            else if (src[k] === "}") depth--;
            k++;
          }
          runStart = k;
          continue;
        }
        k++;
      }
      blank(runStart, k);
      i = k + 1;
    } else {
      i++;
    }
  }
  return out.join("");
}

/** Text of the call's argument list, by counting parens from `open`. */
function argsAt(src: string, open: number): string {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if ("([{".includes(src[i])) depth++;
    else if (")]}".includes(src[i])) {
      depth--;
      if (depth === 0) return src.slice(open + 1, i);
    }
  }
  return "";
}

/** Split a call's argument text on top-level commas. */
function splitTopLevel(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of s) {
    if ("([{".includes(ch)) depth++;
    else if (")]}".includes(ch)) depth--;
    if (ch === "," && depth === 0) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

interface Call {
  fn: "capacityPricePerUnit" | "computeBuildCost";
  args: string;
}

describe("capacity pricing call-site registry", () => {
  const found = new Map<string, Call[]>();
  for (const file of walk(SRC)) {
    const rel = file
      .slice(ROOT.length + 1)
      .split(sep)
      .join("/");
    const src = stripCommentsAndStrings(readFileSync(file, "utf8"));
    // The definitions themselves are not call sites.
    const calls: Call[] = [];
    for (const m of src.matchAll(CALL)) {
      const open = m.index! + m[0].length - 1;
      const args = argsAt(src, open);
      // Skip the declarations (`export function capacityPricePerUnit(` etc.).
      if (/^\s*sectorType\s*:\s*(?:CorporationType|OperatingSectorType)/.test(args)) continue;
      if (/^\s*inputs\s*:\s*BuildCostInputs/.test(args)) continue;
      calls.push({
        fn: m[0].startsWith("compute") ? "computeBuildCost" : "capacityPricePerUnit",
        args,
      });
    }
    if (calls.length > 0) found.set(rel, calls);
  }

  it("has no unregistered capacity-pricing call site", () => {
    const unregistered = [...found.keys()].filter((f) => !(f in REGISTRY));
    expect(
      unregistered,
      `unregistered capacity-pricing call sites: ${unregistered.join(", ")}`
    ).toEqual([]);
  });

  it("has no stale registry entry", () => {
    const stale = Object.keys(REGISTRY).filter((f) => !found.has(f));
    expect(stale, `registry lists files with no call site: ${stale.join(", ")}`).toEqual([]);
  });

  it("registers the right number of calls per file", () => {
    for (const [file, calls] of found) {
      expect(calls.length, `${file} call count changed`).toBe(REGISTRY[file]?.count);
    }
  });

  it("passes a strategy argument at every call site", () => {
    for (const [file, calls] of found) {
      for (const call of calls) {
        if (call.fn === "capacityPricePerUnit") {
          // Positional: the 4th argument IS the strategy. A 3-arg call is the
          // old, strategy-blind signature; the optional model discriminator
          // may follow it as a 5th argument.
          expect(
            splitTopLevel(call.args).length,
            `${file}: capacityPricePerUnit needs at least 4 arguments, got ${splitTopLevel(call.args).length}`
          ).toBeGreaterThanOrEqual(4);
        } else {
          expect(
            /\bstrategyId\s*:/.test(call.args),
            `${file}: computeBuildCost is missing a strategyId key`
          ).toBe(true);
        }
      }
    }
  });

  it("enforces each registered strategy or default choice", () => {
    for (const [file, calls] of found) {
      const entry = REGISTRY[file];
      const nulls = calls.filter((c) => {
        if (c.fn === "computeBuildCost") return /\bstrategyId\s*:\s*null\b/.test(c.args);
        const parts = splitTopLevel(c.args);
        return parts.length >= 4 && parts[3].trim() === "null";
      });
      if (entry.expect === "founding-strategy") {
        for (const call of calls) {
          expect(call.fn, `${file}: founding quote must use computeBuildCost`).toBe(
            "computeBuildCost"
          );
          expect(
            call.args,
            `${file}: founding quote must forward the selected strategy or null`
          ).toMatch(/\bstrategyId\s*:\s*inputs\.strategyId\s*\?\?\s*null\s*(?:,|$)/);
          expect(call.args, `${file}: quote must be for founding`).toMatch(
            /\bfounding\s*:\s*true\b/
          );
        }
      } else if (entry.expect === "sector") {
        const allowed = PER_CALL_NULL_EXCEPTIONS[file] ?? 0;
        expect(
          nulls.length,
          `${file} passes a bare null at ${nulls.length} call(s) but is registered 'sector' (${entry.why})`
        ).toBeLessThanOrEqual(allowed);
      } else {
        expect(
          nulls.length,
          `${file} is registered ${entry.expect} but passes no null (${entry.why})`
        ).toBeGreaterThan(0);
      }
    }
  });
});
