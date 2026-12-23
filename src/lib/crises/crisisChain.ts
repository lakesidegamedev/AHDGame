import type { Db } from "mongodb";
import type { Crisis, CrisisTemplate } from "@/lib/db/types/crisis";
import { ALL_CRISIS_TEMPLATES } from "./templates";
import { createCrisisFromTemplate } from "./createCrisisFromTemplate";
import { isTemplateAllowedInYear } from "./crisisEraWindow";
import { announceVietnamChainStart } from "./vietnamWire";
import {
  getVietnamEscalationLevel,
  openVietnamEscalation,
  VIETNAM_FROM_YEAR,
  VIETNAM_UNTIL_YEAR,
  vietnamTemplateKeyForLevel,
} from "./vietnamEscalation";
import {
  resolveNextTechGridCascadeRung,
  TECH_GRID_CASCADE_FAMILY,
  TECH_GRID_CASCADE_FROM_YEAR,
  TECH_GRID_CASCADE_UNTIL_YEAR,
  techGridCascadeTemplateKeyForRung,
} from "./rules/techGridCascade";
import { crisesCollection } from "@/lib/db/repositories/crises";

/**
 * Chained crisis families.
 *
 * A family is several templates that are rungs of one escalating event. When a
 * rung's crisis expires the chain asks the family where its underlying state now
 * sits and spawns the rung that matches, so a family can climb, hold, or climb
 * back down according to what players did, and a family whose state has fallen
 * to nothing simply stops.
 *
 * This is deliberately a general mechanism rather than Vietnam-specific plumbing.
 * A new family needs a `chain: { family, rung }` on each of its templates, a
 * level resolver here, and nothing else.
 */

/** Where a family's ladder currently sits. 0 (or null) ends the chain. */
export type ChainLevelResolver = (db: Db) => Promise<number>;

export async function getNextTechGridCascadeRung(db: Db): Promise<number> {
  const docs = await crisesCollection(db)
    .find(
      { "chain.family": TECH_GRID_CASCADE_FAMILY },
      { projection: { "chain.rung": 1, status: 1 } }
    )
    .toArray();
  const entries = docs
    .map((doc) => ({
      rung: typeof doc.chain?.rung === "number" ? doc.chain.rung : 0,
      status: String(doc.status ?? ""),
    }))
    .filter((entry) => entry.rung > 0);
  return resolveNextTechGridCascadeRung(entries);
}

export const CHAIN_LEVEL_RESOLVERS: Record<string, ChainLevelResolver> = {
  vietnam: getVietnamEscalationLevel,
  [TECH_GRID_CASCADE_FAMILY]: getNextTechGridCascadeRung,
};

/** Templates in a family, keyed by rung. Pure. */
export function familyTemplates(family: string): Map<number, [string, CrisisTemplate]> {
  const byRung = new Map<number, [string, CrisisTemplate]>();
  for (const [key, template] of Object.entries(ALL_CRISIS_TEMPLATES) as [
    string,
    CrisisTemplate,
  ][]) {
    if (template.chain?.family === family) byRung.set(template.chain.rung, [key, template]);
  }
  return byRung;
}

/** The template key a family should advance to at `level`, or null to stop. Pure. */
export function chainTemplateKeyForLevel(family: string, level: number): string | null {
  if (!(level > 0)) return null;
  return familyTemplates(family).get(level)?.[0] ?? null;
}

/** True when a crisis of this family is already live (or already spawned this turn). */
async function familyIsActive(db: Db, family: string): Promise<boolean> {
  const live = await crisesCollection(db).findOne({ "chain.family": family, status: "active" });
  return live !== null;
}

/**
 * Spawn the next rung for every chained crisis that just expired.
 *
 * Called from the crisis turn immediately after the batch that marks crises
 * resolved, with those same crises. A family whose level has fallen to 0 gets no
 * successor, which is exactly how a de-escalated war ends.
 */
export async function processCrisisChain(
  db: Db,
  resolved: Crisis[],
  currentTurn: number,
  currentYear?: number
): Promise<{ spawned: number }> {
  let spawned = 0;
  const handled = new Set<string>();

  for (const crisis of resolved) {
    const family = crisis.chain?.family;
    if (!family || handled.has(family)) continue;
    handled.add(family);

    const resolver = CHAIN_LEVEL_RESOLVERS[family];
    if (!resolver) continue;

    const level = await resolver(db);
    const nextKey = chainTemplateKeyForLevel(family, level);
    if (!nextKey) continue;
    if (await familyIsActive(db, family)) continue;

    const template = ALL_CRISIS_TEMPLATES[nextKey] as CrisisTemplate;
    // The era window gates the respawn exactly as it gates the opening: a war
    // still above level 0 when the world passes the family's untilYear winds
    // down instead of respawning rungs forever.
    if (currentYear !== undefined && !isTemplateAllowedInYear(template, currentYear)) continue;
    await createCrisisFromTemplate(db, {
      template,
      templateKey: nextKey,
      scope: template.scope,
      countryIds: template.countryIds,
      regionIds: template.regionIds,
      // The successor starts NEXT turn. This spawner runs after the turn's
      // crisis pass, so a successor started on the current turn is never seen
      // by the `turn === startTurn` branch: no wire announcement, no player
      // notifications, and its one-time flat effects silently dropped.
      currentTurn: currentTurn + 1,
      autoSource: "condition",
    });
    spawned++;
  }

  return { spawned };
}

/** Template keys of the two launch-decision crises, one per superpower. */
export const VIETNAM_COMMITMENT_TEMPLATE_KEYS = [
  "vietnam_us_commitment",
  "vietnam_ussr_commitment",
] as const;

export interface OpenVietnamChainResult {
  started: boolean;
  /** Why it did not start, when it did not. */
  reason?: "outside_era_window" | "already_started";
  /** New crisis ids: the opening rung plus the two commitment decisions. */
  crisisIds: string[];
  level: number;
}

/**
 * Start the Vietnam chain.
 *
 * One entry point for both callers. The turn loop calls it every turn and it
 * no-ops until the world reaches the era window; the admin console calls it to
 * start the war on demand. It is idempotent in both directions:
 * `openVietnamEscalation` returns null once the family has opened, so a second
 * call cannot produce a second war, and a chain that has been talked down to
 * nothing stays down rather than restarting.
 *
 * Starting it does three things. The opening rung spawns, so the ladder has its
 * crisis. Both superpowers get their own commitment decision, each with a 24
 * hour window. And the press covers it, globally and in both capitals.
 *
 * The era window is enforced for the admin path too. These templates are dated
 * 1955 to 1975 and a Vietnam war in a 2008 world would be nonsense, so the
 * button reports the refusal rather than quietly producing one.
 */
export async function openVietnamChain(
  db: Db,
  currentTurn: number,
  currentYear: number | null | undefined
): Promise<OpenVietnamChainResult> {
  if (
    typeof currentYear !== "number" ||
    currentYear < VIETNAM_FROM_YEAR ||
    currentYear > VIETNAM_UNTIL_YEAR
  ) {
    return { started: false, reason: "outside_era_window", crisisIds: [], level: 0 };
  }

  const opened = await openVietnamEscalation(db);
  if (!opened) {
    const level = await getVietnamEscalationLevel(db);
    return { started: false, reason: "already_started", crisisIds: [], level };
  }

  const crisisIds: string[] = [];
  const spawn = async (key: string): Promise<void> => {
    const template = ALL_CRISIS_TEMPLATES[key] as CrisisTemplate | undefined;
    if (!template || !isTemplateAllowedInYear(template, currentYear)) return;
    const id = await createCrisisFromTemplate(db, {
      template,
      templateKey: key,
      scope: template.scope,
      countryIds: template.countryIds,
      regionIds: template.regionIds,
      currentTurn,
      autoSource: "condition",
    });
    crisisIds.push(id.toString());
    // A crisis created outside the turn loop's `turn === startTurn` branch is
    // never announced by it, so announce here. Dynamically imported: the turn
    // module imports this one, and a static import back would close the cycle.
    const { announceCrisisStart } = await import("@/lib/turn/crisisTurn");
    const crisis = await crisesCollection(db).findOne({ _id: id });
    if (crisis) await announceCrisisStart(db, crisis);
  };

  const rungKey = vietnamTemplateKeyForLevel(opened.level);
  if (rungKey && !(await familyIsActive(db, "vietnam"))) {
    await spawn(rungKey);
  }
  for (const key of VIETNAM_COMMITMENT_TEMPLATE_KEYS) {
    await spawn(key);
  }

  await announceVietnamChainStart(opened.level);

  return { started: true, crisisIds, level: opened.level };
}

export interface OpenTechGridCascadeResult {
  started: boolean;
  reason?: "outside_era_window" | "already_started";
  crisisId?: string;
  rung: number;
}

/**
 * Start the 4-stage Tech Grid Cascade -> Continental Shock disaster chain on
 * demand. Spawns Rung 1 immediately, announces wire coverage, and lets
 * `processCrisisChain` automatically advance Rungs 2, 3, and 4 as each stage
 * expires. Idempotent per world unless previously cleared by a reset.
 */
export async function openTechGridCascadeChain(
  db: Db,
  currentTurn: number,
  currentYear: number | null | undefined
): Promise<OpenTechGridCascadeResult> {
  if (
    typeof currentYear === "number" &&
    (currentYear < TECH_GRID_CASCADE_FROM_YEAR || currentYear > TECH_GRID_CASCADE_UNTIL_YEAR)
  ) {
    return { started: false, reason: "outside_era_window", rung: 0 };
  }

  const existing = await crisesCollection(db)
    .find(
      { "chain.family": TECH_GRID_CASCADE_FAMILY },
      { projection: { "chain.rung": 1, status: 1 } }
    )
    .toArray();
  if (existing.length > 0) {
    const active = existing.find((doc) => doc.status === "active");
    const highestRung = existing.reduce(
      (max, doc) => Math.max(max, typeof doc.chain?.rung === "number" ? doc.chain.rung : 0),
      0
    );
    return {
      started: false,
      reason: "already_started",
      rung: typeof active?.chain?.rung === "number" ? active.chain.rung : highestRung,
    };
  }

  const firstKey = techGridCascadeTemplateKeyForRung(1);
  if (!firstKey) {
    return { started: false, reason: "outside_era_window", rung: 0 };
  }
  const template = ALL_CRISIS_TEMPLATES[firstKey] as CrisisTemplate | undefined;
  if (!template) {
    return { started: false, reason: "outside_era_window", rung: 0 };
  }

  const id = await createCrisisFromTemplate(db, {
    template,
    templateKey: firstKey,
    scope: template.scope,
    countryIds: template.countryIds,
    regionIds: template.regionIds,
    currentTurn,
    autoGenerated: false,
    autoSource: "condition",
  });

  const { announceCrisisStart } = await import("@/lib/turn/crisisTurn");
  const crisis = await crisesCollection(db).findOne({ _id: id });
  if (crisis) {
    await announceCrisisStart(db, crisis);
  }

  return { started: true, crisisId: id.toString(), rung: 1 };
}
