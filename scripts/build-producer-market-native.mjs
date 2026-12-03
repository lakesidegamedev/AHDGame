import { execFileSync } from "node:child_process";
import { copyFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dir = fileURLToPath(new URL("../rust/producer-market-native/", import.meta.url));
const log = execFileSync(
  "cargo",
  ["build", "--release", "--locked", "--message-format=json-render-diagnostics"],
  {
    cwd: dir,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  }
);
const artifact = log
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line))
  .find(
    (event) =>
      event.reason === "compiler-artifact" && event.target.name === "producer_market_native"
  );
const library = artifact?.filenames.find((file) => /\.(dll|dylib|so)$/.test(file));
if (!library) throw new Error("Cargo did not produce a native producer market library");
copyFileSync(
  library,
  path.join(dir, `producer_market_native.${process.platform}-${process.arch}.node`)
);
