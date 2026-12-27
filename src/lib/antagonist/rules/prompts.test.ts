import { describe, expect, it } from "vitest";
import { antagonistActSchema, antagonistActionSchema } from "../act";
import { ANTAGONIST_ACTION_KINDS } from "./guardrails";
import {
  ANTAGONIST_ACTION_SCHEMA_SPEC,
  ANTAGONIST_EXAMPLE_JSON,
  DOCTRINE_BY_COUNTRY,
  buildAntagonistSystemPrompt,
} from "./prompts";

function extractSchemaActionTypes(): string[] {
  const types = new Set<string>();
  for (const option of antagonistActionSchema.options) {
    const typeSchema = option.shape.type as unknown as {
      value?: unknown;
      values?: unknown[];
      options?: unknown[];
    };
    if (typeof typeSchema.value === "string") {
      types.add(typeSchema.value);
    } else if (Array.isArray(typeSchema.values)) {
      for (const value of typeSchema.values) {
        if (typeof value === "string") types.add(value);
      }
    } else if (Array.isArray(typeSchema.options)) {
      for (const value of typeSchema.options) {
        if (typeof value === "string") types.add(value);
      }
    }
  }
  return Array.from(types).sort();
}

describe("antagonist runner prompts", () => {
  it("covers every single type literal in antagonistActionSchema with no drift", () => {
    const schemaTypes = extractSchemaActionTypes();
    const specTypes = Object.keys(ANTAGONIST_ACTION_SCHEMA_SPEC).sort();
    const guardrailTypes = [...ANTAGONIST_ACTION_KINDS].sort();

    expect(schemaTypes.length).toBeGreaterThan(0);
    expect(specTypes).toEqual(schemaTypes);
    expect(specTypes).toEqual(guardrailTypes);
  });

  it("embeds every allowed action type, forbids invented names, and avoids em/en dashes", () => {
    const schemaTypes = extractSchemaActionTypes();
    for (const countryId of [
      "RU",
      "CN",
      "DE",
      "UK",
      "JP",
      "FR",
      "BR",
      "PL",
      "TR",
      "IT",
      "SE",
      "NG",
    ]) {
      const prompt = buildAntagonistSystemPrompt(countryId);
      expect(prompt).toBe(DOCTRINE_BY_COUNTRY[countryId].systemPrompt);
      for (const actionType of schemaTypes) {
        expect(prompt, `${countryId} missing ${actionType}`).toContain(`- ${actionType}:`);
      }
      expect(prompt).toContain("diplomatic_outreach");
      expect(prompt).toContain("region_cession");
      expect(prompt).toContain("regime_change");
      expect(prompt).toContain("no_action");
      expect(prompt).toContain("policyGoals");
      expect(prompt).toContain(ANTAGONIST_EXAMPLE_JSON);
      expect(prompt.includes("\u2014")).toBe(false);
      expect(prompt.includes("\u2013")).toBe(false);
    }
  });

  it("ships built-in doctrines for major NPP powers and a coalition fallback for others", () => {
    expect(DOCTRINE_BY_COUNTRY.RU?.id).toBe("moscow-doctrine");
    expect(DOCTRINE_BY_COUNTRY.CN?.id).toBe("beijing-doctrine");
    expect(DOCTRINE_BY_COUNTRY.DE?.id).toBe("berlin-doctrine");
    expect(DOCTRINE_BY_COUNTRY.UK?.id).toBe("london-doctrine");
    expect(DOCTRINE_BY_COUNTRY.JP?.id).toBe("tokyo-doctrine");
    for (const countryId of ["PL", "TR", "IT", "SE", "NG"]) {
      expect(DOCTRINE_BY_COUNTRY[countryId]?.id).toBe(
        `${countryId.toLowerCase()}-coalition-doctrine`
      );
      expect(DOCTRINE_BY_COUNTRY[countryId]?.stateFile).toBe(
        `${countryId.toLowerCase()}-doctrine.json`
      );
      expect(buildAntagonistSystemPrompt(countryId)).toContain(countryId);
    }
  });

  it("gives FR and BR dedicated built-in doctrines", () => {
    expect(resolveDoctrineForCountry("FR").id).toBe("paris-doctrine");
    expect(resolveDoctrineForCountry("FR").stateFile).toBe("paris-doctrine.json");
    expect(resolveDoctrineForCountry("BR").id).toBe("brasilia-doctrine");
    expect(resolveDoctrineForCountry("BR").stateFile).toBe("brasilia-doctrine.json");
  });

  it("ships a valid JSON example matching antagonistActSchema", () => {
    const parsed = antagonistActSchema.safeParse(JSON.parse(ANTAGONIST_EXAMPLE_JSON));
    expect(parsed.success).toBe(true);
  });
});
