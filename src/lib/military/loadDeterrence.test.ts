import { expect, it } from "vitest";
import type { Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { NUCLEAR_NODES } from "./nuclearProgram";
import { loadDeterrence } from "./loadDeterrence";

it("scores each armed country under its own code", async () => {
  const memory = createInMemoryDb();
  const adopted = Object.fromEntries(NUCLEAR_NODES.map((node) => [node.key, 1]));
  memory.seed("nuclearPrograms", [
    { _id: "US", adopted, warheads: 2_000 },
    { _id: "FR", adopted, warheads: 0 },
  ]);
  const scores = await loadDeterrence(memory as unknown as Db);
  expect([...scores.keys()]).toEqual(["US"]);
  expect(scores.get("US")).toBeGreaterThan(0);
});
