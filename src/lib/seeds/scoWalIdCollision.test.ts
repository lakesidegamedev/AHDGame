import { describe, it, expect } from "vitest";
import type { State } from "@/lib/db/types/state";
import { scoRegions } from "@/lib/countries/sco/data/scoRegions";
import { walRegions } from "@/lib/countries/wal/data/walRegions";

// Every existing seeded state/region array across all countries + game-start eras.
// SCO/WAL sub-region ids must not collide with any of these (§3.3 of the SP1 spec).
import { states } from "@/lib/countries/us/data/usStates";
import { states1991 } from "@/lib/countries/us/data/usStates1991";
import { ukRegions } from "@/lib/countries/uk/data/ukRegions";
import { ukRegions1991 } from "@/lib/countries/uk/data/ukRegions1991";
import { ieRegions } from "@/lib/countries/ie/data/ieRegions";
import { ieRegions1991 } from "@/lib/countries/ie/data/ieRegions1991";
import { deRegions } from "@/lib/countries/de/data/deRegions";
import { deRegions1991 } from "@/lib/countries/de/data/deRegions1991";
import { jpRegions } from "@/lib/countries/jp/data/jpRegions";
import { jpRegions1991 } from "@/lib/countries/jp/data/jpRegions1991";
import { cnRegions } from "@/lib/countries/cn/data/cnRegions";
import { cnRegions1991 } from "@/lib/countries/cn/data/cnRegions1991";
import { brRegions } from "@/lib/countries/br/data/brRegions";
import { brRegions1991 } from "@/lib/countries/br/data/brRegions1991";

const EXISTING: State[][] = [
  states,
  states1991,
  ukRegions,
  ukRegions1991,
  ieRegions,
  ieRegions1991,
  deRegions,
  deRegions1991,
  jpRegions,
  jpRegions1991,
  cnRegions,
  cnRegions1991,
  brRegions,
  brRegions1991,
];

describe("SCO/WAL sub-region id collisions", () => {
  const existingIds = new Set<string>(EXISTING.flat().map((r) => r._id));

  it("collides with no existing seeded state/region id across all countries + eras", () => {
    for (const r of [...scoRegions, ...walRegions]) {
      expect(existingIds.has(r._id), `${r._id} collides with an existing state id`).toBe(false);
    }
  });

  it("the SCO + WAL sub-region ids are globally unique among themselves", () => {
    const ids = [...scoRegions, ...walRegions].map((r) => r._id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
