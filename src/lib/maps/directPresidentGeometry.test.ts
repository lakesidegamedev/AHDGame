import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { regionBundleFor } from "@/lib/admin/seedDiagnostic/regionBundles";
import type { CountryId } from "@/lib/constants/countries";
import { DIRECT_PRESIDENT_SHARDS } from "./directPresidentGeometry";

describe("direct presidency region shapes", () => {
  it.each(DIRECT_PRESIDENT_SHARDS)("$area draws exactly its seeded regions", (shard) => {
    const seeded = regionBundleFor(shard.baseCountryIds[0] as CountryId, "2027-default")!;
    const drawn = JSON.parse(
      readFileSync(path.join(process.cwd(), "public", shard.url), "utf8")
    ).features.map((f: { properties: { regionCode: string } }) => f.properties.regionCode);
    expect([...shard.codes].sort()).toEqual(seeded.map((r) => r._id).sort());
    expect(drawn.sort()).toEqual([...shard.codes].sort());
  });
});
