import { describe, expect, it } from "vitest";
import {
  INTERNATIONAL_ORGANIZATIONS,
  type BuiltInInternationalOrganizationId,
} from "@/lib/constants/internationalOrganizations";
import { canTableResolutionType } from "@/lib/constants/orgCategory";
import {
  DIRECTIVE_DURATION_TURNS,
  TREATY_TERM_TURNS,
  directiveDurationTurns,
  directivesForOrganization,
  getDirectiveDef,
} from "@/lib/constants/orgDirectives";
import { BUILTIN_ORG_IDENTITY } from "@/lib/constants/orgIdentity";
import { isOrganizationFounded, resolveSeedRoster } from "./founding";
import { buildDirectiveNudgesByCountry } from "./directives";

const DAY1_2027_TREATIES: Array<{
  id: BuiltInInternationalOrganizationId;
  terms: string;
}> = [
  { id: "CRITICAL_MINERALS_CLUB", terms: "critical_minerals_terms" },
  { id: "CLIMATE_ADAPTATION_PACT", terms: "climate_adaptation_terms" },
  { id: "AI_SAFETY_ACCORD", terms: "ai_safety_terms" },
];

const POST_2027_TREATIES: Array<{
  id: BuiltInInternationalOrganizationId;
  year: number;
  terms: string;
}> = [
  { id: "ARCTIC_AGREEMENT", year: 2032, terms: "arctic_terms" },
  { id: "SPACE_TRAFFIC_RULES", year: 2034, terms: "space_traffic_terms" },
];

const ALL_TREATIES = [
  ...DAY1_2027_TREATIES.map((t) => ({ ...t, year: 2027 })),
  ...POST_2027_TREATIES,
];

describe("2027 and post-2027 treaty organisations", () => {
  it.each(DAY1_2027_TREATIES)("$id opens on Day 1 in 2027 with a seeded 2027 roster", ({ id }) => {
    const def = INTERNATIONAL_ORGANIZATIONS[id];
    expect(def.foundedYear).toBe(2027);
    expect(isOrganizationFounded({ def, liveYear: 2026, hasMembers: false })).toBe(false);
    expect(isOrganizationFounded({ def, liveYear: 2027, hasMembers: false })).toBe(true);
    expect(resolveSeedRoster(def, "2027-default").length).toBeGreaterThan(0);
    expect(BUILTIN_ORG_IDENTITY[id].founded).toBe(2027);
  });

  it.each(POST_2027_TREATIES)(
    "$id does not exist before $year and founds empty",
    ({ id, year }) => {
      const def = INTERNATIONAL_ORGANIZATIONS[id];
      expect(def.foundedYear).toBe(year);
      expect(isOrganizationFounded({ def, liveYear: year - 1, hasMembers: false })).toBe(false);
      expect(isOrganizationFounded({ def, liveYear: year, hasMembers: false })).toBe(true);
      expect(isOrganizationFounded({ def, liveYear: 2050, hasMembers: false })).toBe(true);
      expect(resolveSeedRoster(def, "2027-default")).toEqual([]);
      expect(BUILTIN_ORG_IDENTITY[id].founded).toBe(year);
    }
  );

  it.each(ALL_TREATIES)("$id can table its own five-year terms", ({ id, terms }) => {
    const def = INTERNATIONAL_ORGANIZATIONS[id];
    expect(canTableResolutionType(def.category, "directive")).toBe(true);
    expect(canTableResolutionType(def.category, "free_trade_agreement")).toBe(true);
    expect(directivesForOrganization(id).map((d) => d.key)).toContain(terms);
    expect(directiveDurationTurns(terms)).toBe(TREATY_TERM_TURNS);
  });

  it("keeps each treaty's terms out of every other organisation", () => {
    for (const { terms, id } of ALL_TREATIES) {
      for (const other of ["EU", ...ALL_TREATIES.map((t) => t.id).filter((t) => t !== id)]) {
        expect(directivesForOrganization(other).map((d) => d.key)).not.toContain(terms);
      }
    }
    // General directives keep their old term.
    expect(directiveDurationTurns("productivity_compact")).toBe(DIRECTIVE_DURATION_TURNS);
  });

  it("does not stack renewed terms that are still in force", () => {
    const def = getDirectiveDef("ai_safety_terms")!;
    const out = buildDirectiveNudgesByCountry(
      [
        { organizationId: "AI_SAFETY_ACCORD", directiveKey: "ai_safety_terms" },
        { organizationId: "AI_SAFETY_ACCORD", directiveKey: "ai_safety_terms" },
      ],
      new Map([["AI_SAFETY_ACCORD", ["JP", "DE"]]])
    );
    expect(out.get("JP")?.get(def.metricId)).toBe(def.delta);
  });
});
