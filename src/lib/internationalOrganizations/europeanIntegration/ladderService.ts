/**
 * Stored state for worlds that integrate by treaty ladder. A 1953 world owns one;
 * later presets keep their existing European institutions and never read this.
 */
import type { Db } from "mongodb";
import type { MacroCountryState } from "@/lib/world/macro/types";
import type { GameState } from "@/lib/db/types/gameState";
import { ACTIVE_MACRO_COUNTRY_FILTER } from "@/lib/world/macro/retirement";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { macroCountriesCollection } from "@/lib/db/repositories/macroCountries";
import { backgroundTreatyObjections } from "./rules";
import {
  EUROPEAN_TREATIES,
  EUROPEAN_TREATY_IDS,
  accessionConsents,
  decideApplication,
  decideTreaty,
  expireTreaties,
  openingLadder1953,
  type EuropeanTreatyId,
  type IntegrationLadder,
} from "./rules/integrationLadder";
import { applyTreatyAction, type TreatyAction } from "./rules/treatyDecisions";

export interface StoredIntegrationLadder {
  revision: number;
  treaties: IntegrationLadder;
}

const LADDER_PRESET = "1953-default";

export const LADDER_PROJECTION = { preset: 1, currentTurn: 1, europeanLadder: 1 } as const;

/** Whether worlds of this preset integrate by treaty. */
export function integratesByTreaty(preset: string | null | undefined): boolean {
  return preset === LADDER_PRESET;
}

/** The world's ladder, or null where integration does not run on one. */
export function readIntegrationLadder(
  world: Pick<GameState, "preset" | "europeanLadder"> | null | undefined
): IntegrationLadder | null {
  if (!world || !integratesByTreaty(world.preset)) return null;
  // The opening position is dated to turn 0, so it reads the same before and
  // after the first write.
  return world.europeanLadder?.treaties ?? openingLadder1953(0);
}

export async function loadIntegrationLadder(
  db: Db
): Promise<{ ladder: IntegrationLadder; turn: number } | null> {
  const world = await gameStateCollection(db).findOne(
    { _id: "current" },
    { projection: LADDER_PROJECTION }
  );
  const ladder = readIntegrationLadder(world);
  return ladder ? { ladder, turn: world?.currentTurn ?? 0 } : null;
}

async function mutateLadder(
  db: Db,
  change: (ladder: IntegrationLadder) => IntegrationLadder
): Promise<boolean> {
  // bounded-cas-retry(maxAttempts=4): Retry only when another law changed the one stored ladder first.
  for (let attempt = 0; attempt < 4; attempt++) {
    const world = await gameStateCollection(db).findOne(
      { _id: "current" },
      { projection: LADDER_PROJECTION }
    );
    const ladder = readIntegrationLadder(world);
    if (!ladder) return false;
    const next = change(ladder);
    if (next === ladder) return false;
    const revision = world?.europeanLadder?.revision;
    const result = await gameStateCollection(db).updateOne(
      { _id: "current", "europeanLadder.revision": revision ?? { $exists: false } },
      { $set: { europeanLadder: { revision: (revision ?? 0) + 1, treaties: next } } }
    );
    if (result.matchedCount === 1) return true;
  }
  throw new Error("European treaties changed concurrently; retry");
}

/** Resolves to whether the decision still applied and changed anything. */
export async function recordEnactedTreatyAction(
  db: Db,
  countryId: string,
  treaty: EuropeanTreatyId,
  action: TreatyAction,
  billId: string,
  turn: number,
  applicant?: string
): Promise<boolean> {
  return mutateLadder(db, (ladder) =>
    applyTreatyAction(ladder, treaty, countryId, action, billId, turn, applicant)
  );
}

/** Countries whose answer a treaty, or an application to join it, still waits for. */
function awaitedBy(ladder: IntegrationLadder, id: EuropeanTreatyId): string[] {
  const record = ladder[id];
  if (record?.status === "open") return record.parties.filter((party) => !record.decisions[party]);
  const application = record?.application;
  if (!application) return [];
  return accessionConsents(ladder, id, application.countryId).filter(
    (member) => !application.decisions[member]
  );
}

/** Background signatories answer open treaties; lapsed ones are closed. */
export async function reconcileIntegrationLadder(db: Db, turn: number): Promise<boolean> {
  const current = await loadIntegrationLadder(db);
  if (!current) return false;
  const undecided = new Set<string>();
  for (const id of EUROPEAN_TREATY_IDS) {
    for (const party of awaitedBy(current.ladder, id)) undecided.add(party);
  }
  if (undecided.size === 0) return mutateLadder(db, (ladder) => expireTreaties(ladder, turn));
  const governments = await macroCountriesCollection<MacroCountryState>(db)
    .find(
      { _id: { $in: [...undecided] }, ...ACTIVE_MACRO_COUNTRY_FILTER },
      {
        projection: {
          entityId: 1,
          stability: 1,
          fiscalCapacity: 1,
          tradeExposure: 1,
          economicSystem: 1,
        },
      }
    )
    .toArray();
  return mutateLadder(db, (ladder) => {
    let next = ladder;
    for (const government of governments) {
      for (const id of EUROPEAN_TREATY_IDS) {
        if (!awaitedBy(next, id).includes(government.entityId)) continue;
        const market = EUROPEAN_TREATIES[id].bloc === "eastern" ? "planned" : "common";
        const objections = backgroundTreatyObjections(government, market);
        if (!objections) continue;
        const answer = {
          approved: objections.length === 0,
          decisionId: `${id}:${government.entityId}:${turn}`,
          turn,
        };
        next =
          next[id]?.status === "open"
            ? decideTreaty(next, id, government.entityId, answer)
            : decideApplication(next, id, government.entityId, answer);
      }
    }
    return expireTreaties(next, turn);
  });
}
