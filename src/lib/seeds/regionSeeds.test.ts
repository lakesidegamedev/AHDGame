import { describe, expect, it } from "vitest";
import { deRegions } from "@/lib/countries/de/data/deRegions";
import { cnRegions } from "@/lib/countries/cn/data/cnRegions";
import { jpRegions } from "@/lib/countries/jp/data/jpRegions";
import { ieRegions } from "@/lib/countries/ie/data/ieRegions";
import { brRegions } from "@/lib/countries/br/data/brRegions";
import { ukRegions } from "@/lib/countries/uk/data/ukRegions";

describe("region seed state-id uniqueness across countries", () => {
  it("no two countries share a state _id (HB-style collision guard)", () => {
    const sets: [string, { _id: string }[]][] = [
      ["DE", deRegions],
      ["CN", cnRegions],
      ["JP", jpRegions],
      ["IE", ieRegions],
      ["BR", brRegions],
      ["UK", ukRegions],
    ];
    const seen = new Map<string, string>();
    const collisions: string[] = [];
    for (const [cc, regions] of sets)
      for (const r of regions) {
        if (seen.has(r._id)) collisions.push(`${r._id}: ${seen.get(r._id)} vs ${cc}`);
        else seen.set(r._id, cc);
      }
    expect(collisions).toEqual([]);
  });
});
