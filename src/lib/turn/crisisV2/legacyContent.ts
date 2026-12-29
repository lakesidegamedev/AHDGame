import type { CrisisTemplate } from "@/lib/db/types/crisis";
import { ALL_CRISIS_TEMPLATES, getTemplateDuration } from "@/lib/crises/templates";
import { resolveCrisisDuration } from "@/lib/crises/crisisDuration";
import { legacyStoredEffectsModule } from "@/lib/crises/v2/effectModule";
import {
  AD_HOC_TEMPLATE_KEY,
  convertLegacyTemplate,
  legacyDefinitionId,
} from "@/lib/crises/v2/legacyConvert";
import type { CrisisDefinition } from "@/lib/crises/v2/types";
import {
  getCrisisDefinition,
  registerCrisisDefinition,
  registerCrisisEffectModule,
} from "./registry";

let keysByTemplate: Map<object, string> | null = null;

const AD_HOC_TEMPLATE: Pick<
  CrisisTemplate,
  "name" | "scope" | "interactionDefinition" | "globalResponse"
> = {
  name: "Crisis",
  scope: "country",
};

/** Default length a registered template definition reports, before a crisis overrides it. */
function defaultDuration(template: CrisisTemplate): number | null {
  const authored = getTemplateDuration(template, template.scope) ?? template.durationTurns ?? null;
  const interactive = Boolean(template.interactionDefinition || template.globalResponse);
  return resolveCrisisDuration(authored, { interactive });
}

/**
 * Registers the effect module and one scripted definition per authored
 * template, plus the generic definition for templates built at runtime
 * (campaign events). Idempotent.
 */
export function ensureLegacyCrisisContent(): void {
  if (getCrisisDefinition(legacyDefinitionId(AD_HOC_TEMPLATE_KEY))) return;
  registerCrisisEffectModule(legacyStoredEffectsModule);
  for (const [key, template] of Object.entries(ALL_CRISIS_TEMPLATES) as [
    string,
    CrisisTemplate,
  ][]) {
    registerCrisisDefinition(
      convertLegacyTemplate({ key, template, durationTurns: defaultDuration(template) })
    );
  }
  registerCrisisDefinition(
    convertLegacyTemplate({
      key: AD_HOC_TEMPLATE_KEY,
      template: AD_HOC_TEMPLATE,
      durationTurns: null,
    })
  );
}

/** The definition a crisis created from this template key runs on. */
export function legacyDefinitionFor(templateKey: string | undefined): CrisisDefinition {
  ensureLegacyCrisisContent();
  const key =
    templateKey && getCrisisDefinition(legacyDefinitionId(templateKey))
      ? templateKey
      : AD_HOC_TEMPLATE_KEY;
  return getCrisisDefinition(legacyDefinitionId(key)) as CrisisDefinition;
}

/**
 * Definition for a crisis made from `template`. Spawners often pass the
 * template without its key, so the key is found by identity in the registry.
 */
export function legacyDefinitionForTemplate(
  template: object,
  templateKey: string | undefined
): CrisisDefinition {
  if (templateKey) return legacyDefinitionFor(templateKey);
  let keyByTemplate = keysByTemplate;
  if (!keyByTemplate) {
    keyByTemplate = new Map(
      Object.entries(ALL_CRISIS_TEMPLATES).map(([key, value]) => [value as object, key])
    );
    keysByTemplate = keyByTemplate;
  }
  return legacyDefinitionFor(keyByTemplate.get(template));
}

/** Test seam; kept for callers, since ensure now follows the registry itself. */
export function resetLegacyCrisisContentForTests(): void {}
