import type { LawFamilyDefinition, LegislativePosition } from "../catalog";
import type { OpeningLawReference } from "../openingLaw";
import type { ResetLawProgramDocument } from "../program";
import type { LawChoice, LawScope } from "./eligibility";
import { lawProgramMetricStrength, type LawProgramDelivery } from "./programEffects";
import { familyMetricIds } from "./familyMetricEffects";
import { standingLawLeverNote } from "./lawLevers";
import { openingChoice1991 } from "./reviewCatalog";
import type { ResetCountry } from "../fundingOwner";
import { getTurnInYear } from "@/lib/countrySystems/fiscalCalendar";

/** First turn after `turn` on which an annual funding round runs, or null if the calendar never hits it. */
export function nextAnnualFundingTurn(turn: number, fundingTurnInYear: number): number | null {
  for (let next = turn + 1; next <= turn + 96; next++) {
    if (getTurnInYear(next) === fundingTurnInYear) return next;
  }
  return null;
}

export type MetricLawState =
  | "equilibrium"
  | "pushing_favorable"
  | "pushing_unfavorable"
  | "implementation_stalled"
  | "awaiting_first_funding";

export interface MetricLawStatus {
  familyId: string;
  familyTitle: string;
  currentLawTitle: string;
  policyLevelTitle: string;
  state: MetricLawState;
  favorableNormalizedPoints: number | null;
  /** Turn of the first funding round, set only while awaiting first funding and when derivable. */
  nextFundingTurn?: number | null;
  /** Direct game-rule lever note for national standing laws. */
  leverNote?: string | null;
}

type CurrentProgram = Pick<
  ResetLawProgramDocument,
  "familyId" | "choice" | "titleSnapshot" | "primaryMetricEffects"
>;

function levelTitle(family: LawFamilyDefinition, choice: LawChoice): string {
  if (choice === "leave_to_states") return "Leave it to the States";
  return family.levels.find((level) => level.position === choice)?.title ?? "Current policy level";
}

function enactedState(
  points: number,
  implementationFactor: number,
  awaitingFirstFunding: boolean
): MetricLawState {
  if (awaitingFirstFunding) return "awaiting_first_funding";
  if (implementationFactor === 0) return "implementation_stalled";
  if (Math.abs(points) < 0.00005) return "equilibrium";
  return points > 0 ? "pushing_favorable" : "pushing_unfavorable";
}

/**
 * Portable read model for the laws that define or are changing each metric's
 * policy environment. Opening laws are the equilibrium already reflected in
 * the seeded observation. A replacement law reports only its funded modeled
 * pressure; the metric owner remains responsible for the observed value.
 */
export function buildMetricLawStatuses(input: {
  country: ResetCountry;
  scope: LawScope;
  families: readonly LawFamilyDefinition[];
  references: Readonly<Record<string, OpeningLawReference>>;
  programs: readonly CurrentProgram[];
  delivery: readonly LawProgramDelivery[];
  /**
   * Net pressure per family and metric relative to the opening law, the quantity
   * the metric owner settles on. When present it replaces the authored gross
   * points, so a replacement law reads only as strong as its change from the
   * law it replaced, and an underfunded opening law reads as a drag.
   */
  netByFamily?: Readonly<Record<string, Readonly<Record<string, number>>>>;
  /** Turn of the next annual funding round, shown to programs that have not been funded yet. */
  nextFundingTurn?: number | null;
}): Readonly<Record<string, MetricLawStatus[]>> {
  const programsByFamily = new Map(input.programs.map((program) => [program.familyId, program]));
  const deliveryByFamily = new Map(input.delivery.map((row) => [row.familyId, row]));
  const awaitingFamilies = new Set(
    input.delivery.filter((row) => row.awaitingFirstFunding).map((row) => row.familyId)
  );
  const byMetric = new Map<string, MetricLawStatus[]>();

  for (const family of input.families) {
    if (!family.availability[input.scope].includes(input.country)) continue;
    const reference = input.references[family.id];
    if (!reference) continue;
    const program = programsByFamily.get(family.id);
    const openingChoice: LegislativePosition = openingChoice1991(reference);

    for (const metricId of familyMetricIds(family)) {
      const rows = byMetric.get(metricId) ?? [];
      const net = input.netByFamily ? (input.netByFamily[family.id]?.[metricId] ?? 0) : null;
      const leverNote =
        input.scope === "national"
          ? standingLawLeverNote(family.id, program ? program.choice : openingChoice)
          : null;
      if (!program) {
        const drift = net !== null && Math.abs(net) >= 0.00005;
        rows.push({
          familyId: family.id,
          familyTitle: family.title,
          currentLawTitle: reference.currentLaw,
          policyLevelTitle: levelTitle(family, openingChoice),
          state: drift ? (net > 0 ? "pushing_favorable" : "pushing_unfavorable") : "equilibrium",
          favorableNormalizedPoints: drift ? net : null,
          ...(leverNote ? { leverNote } : {}),
        });
      } else {
        const factor = lawProgramMetricStrength(deliveryByFamily.get(family.id));
        const authored = program.primaryMetricEffects.find(
          (effect) => effect.metricId === metricId
        );
        const points =
          net ?? Number(((authored?.favorableNormalizedPoints ?? 0) * factor).toFixed(4));
        const awaiting = awaitingFamilies.has(family.id) && factor === 0;
        rows.push({
          familyId: family.id,
          familyTitle: family.title,
          currentLawTitle: program.titleSnapshot,
          policyLevelTitle: levelTitle(family, program.choice),
          state: enactedState(points, factor, awaiting),
          favorableNormalizedPoints: points,
          ...(awaiting ? { nextFundingTurn: input.nextFundingTurn ?? null } : {}),
          ...(leverNote ? { leverNote } : {}),
        });
      }
      byMetric.set(metricId, rows);
    }
  }

  return Object.fromEntries(
    [...byMetric.entries()].map(([metricId, rows]) => [
      metricId,
      rows.sort((a, b) => a.familyId.localeCompare(b.familyId)),
    ])
  );
}
