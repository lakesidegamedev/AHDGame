import { ObjectId } from "mongodb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createCrisisInstance } from "@/lib/crises/v2/instance";
import { makeDefinition } from "@/lib/crises/v2/testFixtures";
import {
  registerCrisisDefinition,
  resetCrisisV2RegistryForTests,
} from "@/lib/turn/crisisV2/registry";

const roles = vi.hoisted(() => ({ derived: [] as string[] }));
vi.mock("@/lib/gameState", () => ({
  getGameState: async () => ({ currentTurn: 10 }),
  getGameStateCore: async () => ({ currentTurn: 10 }),
}));
vi.mock("@/lib/crises/interactionEngine", () => ({
  resolveCharacterRoles: async () => roles.derived,
}));

import { getAvailableLevers } from "./queries";

const characterId = new ObjectId();
const crisisId = new ObjectId();

function makeDb(
  opts: {
    stage?: "onset" | "resolved";
    pulls?: unknown[];
    country?: string;
    currentNodeId?: string;
    resolved?: boolean;
    aidNode?: object;
  } = {}
) {
  const instance = {
    ...createCrisisInstance(makeDefinition(), 0),
    stage: opts.stage ?? "onset",
    severity: 40,
  };
  const reads: string[] = [];
  const db = {
    collection(name: string) {
      reads.push(name);
      const rows: Record<string, unknown[]> = {
        characters: [],
        crises: [
          { _id: crisisId, scope: "country", countryIds: ["US"], regionIds: [], v2: instance },
        ],
        corporations: [],
        crisisLeverUses: opts.pulls ?? [],
        congressLeaders: [],
        crisisInteractions: [
          {
            crisisId,
            currentNodeId: opts.currentNodeId ?? "aid",
            resolvedAt: opts.resolved ? new Date() : null,
            decisionTree: [{ nodeId: "aid", ...opts.aidNode }],
          },
        ],
      };
      return {
        findOne: async () =>
          name === "characters"
            ? { _id: characterId, countryId: opts.country ?? "US", currentOffice: null }
            : name === "federalBudget"
              ? { gdp: 900, gdpSmoothed: 1_000, currencyCode: "USD" }
              : null,
        find: () => ({ toArray: async () => rows[name] ?? [] }),
      };
    },
  };
  return { db: db as never, reads };
}

beforeEach(() => {
  resetCrisisV2RegistryForTests();
  registerCrisisDefinition(makeDefinition());
  roles.derived = ["any", "headOfState"];
});

describe("getAvailableLevers", () => {
  it("lists only the levers the viewer's roles allow", async () => {
    const { db } = makeDb();
    const result = await getAvailableLevers(db, characterId);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      crisisId: crisisId.toString(),
      stage: "onset",
      severity: 40,
    });
    expect(result[0].levers.map((lever) => lever.id)).toEqual(["stimulus"]);
  });

  it("flags legislature levers as going through a bill", async () => {
    roles.derived = ["any"];
    const { db } = makeDb();
    const legislator = {
      collection: (name: string) => {
        const base = (db as { collection: (n: string) => Record<string, unknown> }).collection(
          name
        );
        return name === "congressLeaders"
          ? { ...base, findOne: async () => ({ _id: new ObjectId() }) }
          : base;
      },
    };
    const result = await getAvailableLevers(legislator as never, characterId);
    expect(result[0].levers).toEqual([
      expect.objectContaining({ id: "relief-bill", viaBill: true }),
    ]);
  });

  it("hides a lever on cooldown, counting pulls the turn phase has not seen yet", async () => {
    const { db } = makeDb({
      pulls: [{ crisisId, leverId: "stimulus", submittedTurn: 9 }],
    });
    expect(await getAvailableLevers(db, characterId)).toEqual([]);
  });

  it("returns nothing for a holder in another country or a resolved crisis", async () => {
    expect(await getAvailableLevers(makeDb({ country: "DE" }).db, characterId)).toEqual([]);
    expect(await getAvailableLevers(makeDb({ stage: "resolved" }).db, characterId)).toEqual([]);
  });

  it("does no per-crisis queries", async () => {
    const { db, reads } = makeDb();
    await getAvailableLevers(db, characterId);
    expect(reads.filter((name) => name === "crises")).toHaveLength(1);
    expect(reads.filter((name) => name === "crisisLeverUses")).toHaveLength(1);
  });

  it("carries the node's pledge bounds and the sender's GDP on an aid lever", async () => {
    const definition = makeDefinition();
    registerCrisisDefinition({
      ...definition,
      levers: [
        ...definition.levers,
        {
          ...definition.levers[0],
          id: "pool.aid",
          legacy: { kind: "aid", nodeId: "aid" },
        },
      ],
    });
    const { db } = makeDb({ aidNode: { type: "aid", aidMaxPctGdp: 0.01, aidDefaultPctGdp: 0.02 } });
    const result = await getAvailableLevers(db, characterId);
    const aid = result[0].levers.find((lever) => lever.id === "pool.aid");
    expect(aid?.aid).toEqual({
      defaultPctGdp: 0.01,
      maxPctGdp: 0.01,
      senderGdp: 1_000,
      currencyCode: "USD",
    });
    expect(result[0].levers.find((lever) => lever.id === "stimulus")?.aid).toBeUndefined();
  });
});

it("offers the collective contribution only while the funding step is open", async () => {
  const definition = makeDefinition();
  registerCrisisDefinition({
    ...definition,
    levers: [
      {
        ...definition.levers[0],
        id: "pool.fund.contribute",
        legacy: { kind: "collective", nodeId: "fund", optionId: "contribute" },
      },
    ],
  });
  const aidNode = { nodeId: "fund", type: "collective", options: [{ optionId: "contribute" }] };
  const available = (currentNodeId: string, resolved = false) =>
    getAvailableLevers(makeDb({ aidNode, currentNodeId, resolved }).db, characterId);
  expect(await available("response")).toEqual([]);
  expect((await available("fund"))[0].levers.map((l) => l.id)).toEqual(["pool.fund.contribute"]);
  expect(await available("fund", true)).toEqual([]);
});
