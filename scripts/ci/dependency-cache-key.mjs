import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { stripVersionOnlyFields } from "./needs-full-static.mjs";

const hash = createHash("sha256");
for (const path of ["package.json", "package-lock.json"]) {
  const manifest = stripVersionOnlyFields(path, readFileSync(path, "utf8"));
  hash.update(path).update("\0").update(JSON.stringify(manifest)).update("\0");
}
console.log(hash.digest("hex"));
