import type { Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import { crisesCollection } from "@/lib/db/repositories/crises";
import { isOnCooldown, loadCooldownMap, stampCooldown } from "./autoCrisisCooldown";
import { createCrisisFromTemplate } from "./createCrisisFromTemplate";
import { ALL_CRISIS_TEMPLATES } from "./templates";

export const DEBT_CEILING_TEMPLATE_KEY = "debt_ceiling_crisis";

/**
 * Starts the debt ceiling crisis for a country whose new law pushes borrowing past
 * its limit. It shares the template's own cooldown with the automatic spawner, so
 * a run of costly bills starts one standoff rather than one each.
 */
export async function startDebtCeilingCrisis(
  db: Db,
  countryId: CountryId,
  currentTurn: number
): Promise<boolean> {
  const template = ALL_CRISIS_TEMPLATES[DEBT_CEILING_TEMPLATE_KEY];
  const cooldownTurns = template.autoTrigger?.cooldownTurns ?? 0;
  const cooldowns = await loadCooldownMap(db);
  if (isOnCooldown(cooldowns, DEBT_CEILING_TEMPLATE_KEY, countryId, currentTurn, cooldownTurns))
    return false;
  const running = await crisesCollection(db).findOne(
    { templateKey: DEBT_CEILING_TEMPLATE_KEY, countryIds: countryId, status: "active" },
    { projection: { _id: 1 } }
  );
  if (running) return false;

  const crisisId = await createCrisisFromTemplate(db, {
    template,
    templateKey: DEBT_CEILING_TEMPLATE_KEY,
    scope: "country",
    countryIds: [countryId],
    regionIds: [],
    currentTurn,
    autoSource: "condition",
  });
  await stampCooldown(db, cooldowns, DEBT_CEILING_TEMPLATE_KEY, countryId, currentTurn);

  // Only the crisis turn announces crises, and only on their start turn. Imported
  // here because the turn module reaches this file through the template registry.
  const { announceCrisisStart } = await import("@/lib/turn/crisisTurn");
  const crisis = await crisesCollection(db).findOne({ _id: crisisId });
  if (crisis) await announceCrisisStart(db, crisis);
  return true;
}
