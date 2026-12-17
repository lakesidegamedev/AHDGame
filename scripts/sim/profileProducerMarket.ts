/** Synthetic training workload for the Linux market addon. Runs without a database. */
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import {
  HF_OMIT_RECEIPT_FILLS,
  HF_SKIP_PRICES,
  packRustMarket,
  type PreparedBinMarketBinding,
  type RustMarketInput,
} from "@/lib/market/producerMarket/rustBridge";

const addon = process.argv[2];
if (!addon) throw new Error("Expected the path to a built market addon");
const { PreparedBinMarket, feasible_production_sparse_bin: solve } = createRequire(
  resolve("package.json")
)(resolve(addon)) as {
  feasible_production_sparse_bin(
    columns: Uint32Array,
    rows: Uint32Array,
    coefficients: Float64Array,
    available: Float64Array,
    values: Float64Array,
    maxPivots: number
  ): Float64Array;
  PreparedBinMarket: new (indices: Uint32Array, values: Float64Array) => PreparedBinMarketBinding;
};
const digest = createHash("sha256");

type Market = "shared" | "routed" | "local" | "deep";

function runMarket(mode: Market, lanes: number, sellers: number, buyers: number) {
  const accounts = [];
  const offers = [];
  const orders = [];
  const countries = mode === "deep" ? 2 : 8;
  for (let i = 0; i < lanes; i++) {
    const lane = { commodity: "commodity-" + i, book: "world" };
    const ids: string[] = [];
    for (let j = 0; j < sellers; j++) {
      const id = "seller-" + i + "-" + j;
      ids.push(id);
      accounts.push({ id, cash: 0 });
      offers.push({
        ...lane,
        id,
        accountId: id,
        units: (mode === "deep" ? 60 : 1) + ((i * 19 + j * 47) % 65) + 0.125,
        unitPrice:
          1 +
          (mode === "deep"
            ? ((j * 13) % sellers) / sellers
            : ((j * 13) % Math.ceil(sellers / 3)) / 24),
        countryId: "C" + (j % countries),
      });
    }
    const routes = Array.from({ length: 8 }, (_, k) => ids.filter((_, j) => j % 8 !== k));
    for (let j = 0; j < buyers; j++) {
      const id = "buyer-" + i + "-" + j;
      accounts.push({ id, cash: j % 17 === 0 ? 0.35 : 1 + ((j * 33 + i * 7) % 41) });
      orders.push({
        ...lane,
        id,
        accountId: id,
        units: 1.75 + ((i * 3 + j * 5) % 21),
        maximumUnitPrice: 1.5 + (j % 27) / 23,
        countryId: "C" + (j % countries),
        fairShare: mode === "shared" || mode === "routed",
        homeCountryFirst: mode !== "shared",
        ...(mode !== "shared" && j % 9 !== 1 ? { eligibleOfferIds: routes[j % 8] } : {}),
        ...(j % 7 === 2 ? { maximumSpend: 2 + (j % 11) } : {}),
      });
    }
  }
  const input: RustMarketInput = {
    accounts,
    offers,
    orders,
    turn: 5,
    trackCountryBooks: false,
    demandCurve: { priceSensitivity: 4, preferenceByAccount: {} },
  };
  const { u32s, f64s } = packRustMarket(input, true);
  const market = new PreparedBinMarket(u32s, f64s);
  try {
    market.set_flags(HF_OMIT_RECEIPT_FILLS | HF_SKIP_PRICES | u32s[0], false);
    // Early planning passes change most offers. Later passes change fewer.
    for (let pass = 0; pass < 10; pass++) {
      const indices = [];
      const values = [];
      for (let k = pass % 3; k < offers.length; k += 1 + pass) {
        indices.push(k);
        values.push(offers[k].units * (1 + ((pass % 4) - 2) / 23));
      }
      market.patch_offers(Uint32Array.from(indices), Float64Array.from(values));
      digest.update(market.settle_planning());
    }
    digest.update(market.settle_full(u32s[0]));
  } finally {
    market.free();
  }
}

for (const mode of ["shared", "routed", "local"] as const) runMarket(mode, 22, 60, 225);
runMarket("deep", 42, 88, 240);
// Exercise scarce inputs, shared outputs and binding resource limits.
function runFeasibility() {
  const activities = 512;
  const resources = 41;
  const columns = new Uint32Array(activities + 1);
  const rows = [];
  const coefficients = [];
  const supply = Float64Array.from({ length: resources }, (_, i) =>
    i % 3 === 0 ? 50 + i : 0.1 + i * 0.23
  );
  const values = new Float64Array(activities);
  for (let j = 0; j < activities; j++) {
    values[j] = 1 + ((j * 17) % 119) / 5;
    for (let k = 0; k < 6 + (j % 4); k++) {
      rows.push((j * 37 + k * (1 + (j % 37))) % resources);
      const units = 0.1 + ((j * 31 + k * 23) % 123) / 37;
      coefficients.push(k < 2 ? -units * 1.2 : units);
    }
    columns[j + 1] = rows.length;
  }
  const plan = solve(
    columns,
    Uint32Array.from(rows),
    Float64Array.from(coefficients),
    supply,
    values,
    0
  );
  if (plan[activities] !== 0) throw new Error("Training plan did not converge");
  digest.update(plan);
}

runFeasibility();
console.log(digest.digest("hex"));
