import type { CycleAnchors } from "@/lib/elections/cycleAnchorContext";

/**
 * Four-year parliaments of the 2027 start whose election types ride a Cold War
 * anchor elsewhere. Both chambers of a country vote together.
 */
export const MODERN_2027_PARLIAMENTS = {
  PL: { electionTypes: ["sejm", "senat"], anchor: "plSejm" },
  HU: { electionTypes: ["nationalAssembly"], anchor: "huNationalAssembly" },
  RO: { electionTypes: ["chamberOfDeputies", "senat"], anchor: "roParliament" },
  BG: { electionTypes: ["nationalAssembly"], anchor: "bgAssembly" },
} as const satisfies Record<
  string,
  { electionTypes: readonly string[]; anchor: keyof CycleAnchors }
>;

/** The 2027 anchor a parliament race follows, or undefined when it has its own row. */
export function modern2027ParliamentAnchor(
  countryId: string | null | undefined,
  electionType: string
): (typeof MODERN_2027_PARLIAMENTS)[keyof typeof MODERN_2027_PARLIAMENTS]["anchor"] | undefined {
  for (const [id, row] of Object.entries(MODERN_2027_PARLIAMENTS)) {
    const types: readonly string[] = row.electionTypes;
    if (id === countryId && types.includes(electionType)) return row.anchor;
  }
  return undefined;
}
