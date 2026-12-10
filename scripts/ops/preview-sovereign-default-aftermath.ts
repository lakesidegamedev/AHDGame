/**
 * Preview the next turn from a read-only federal budget extract on stdin.
 * Input contains the current turn and the affected countries' budget rows.
 */
import { readFileSync } from "node:fs";
import { z } from "zod";
import { currentSovereignCreditRating } from "@/lib/budget/rules/sovereignRate";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import {
  GDP_SMOOTHING_INERTIA,
  smoothNationalGdpPerTurn,
  toRealOutput,
} from "@/lib/metricEngine/rules/priceLevel";
import {
  historicDefaultGdpCatchup,
  projectSovereignDefaultAftermath,
  sovereignDefaultGdpRetention,
} from "@/lib/sovereignDefault/rules/aftermath";

const snapshot = z.object({
  currentTurn: z.number().int().nonnegative(),
  countries: z.array(
    z.object({
      countryId: z.string().min(1),
      debtToGdpRatio: z.number().nonnegative(),
      creditRating: z.enum(["AAA", "AA", "A", "BBB", "BB", "B", "CCC"]),
      sovereignCrisisState: z
        .enum(["normal", "warning", "crisisPending", "crisisResolving", "recovering"])
        .optional(),
      crisisChoice: z.enum(["repudiate", "restructure", "bailout", "monetize"]).nullish(),
      lastDefaultTurn: z.number().int().nonnegative().nullish(),
      currencyCode: z.string().min(1),
      debtPrincipal: z.number().nonnegative(),
      nationalBudgetGdp: z.number().positive(),
      regionalNominalGdp: z.number().positive(),
      priceIndex: z.number().positive().nullish(),
      verifiedMissedGdpShock: z.boolean().optional(),
    })
  ),
});

const input = snapshot.parse(JSON.parse(readFileSync(0, "utf8")));

function modelCatchup(country: (typeof input.countries)[number], snapshotTurn: number) {
  if (!country.verifiedMissedGdpShock) return null;
  const plan = historicDefaultGdpCatchup(country, snapshotTurn);
  if (!plan) return null;
  const nominalOutput = country.regionalNominalGdp;
  const realOutput = toRealOutput(nominalOutput, country.priceIndex);
  let baselineBudgetGdp = country.nationalBudgetGdp;
  let correctionBudgetGdp = baselineBudgetGdp;
  const milestones = [];

  for (let elapsed = 1; elapsed <= plan.turns; elapsed++) {
    const remainingOutput = plan.retentionPerTurn ** elapsed;
    baselineBudgetGdp = smoothNationalGdpPerTurn(
      baselineBudgetGdp,
      nominalOutput,
      GDP_SMOOTHING_INERTIA,
      TURNS_PER_YEAR
    );
    correctionBudgetGdp = smoothNationalGdpPerTurn(
      correctionBudgetGdp,
      nominalOutput * remainingOutput,
      GDP_SMOOTHING_INERTIA,
      TURNS_PER_YEAR
    );
    if (elapsed % (TURNS_PER_YEAR / 2) === 0) {
      milestones.push({
        turn: snapshotTurn + elapsed,
        elapsed,
        realOutputChangePct: (remainingOutput - 1) * 100,
        realOutputBefore: realOutput,
        realOutputAfter: realOutput * remainingOutput,
        baselineDebtToGdp: country.debtPrincipal / baselineBudgetGdp,
        catchupDebtToGdp: country.debtPrincipal / correctionBudgetGdp,
      });
    }
  }
  return { ...plan, firstTurn: snapshotTurn + 1, milestones };
}

const turn = input.currentTurn + 1;
const countries = input.countries.map((country) => ({
  countryId: country.countryId,
  currencyCode: country.currencyCode,
  resolution: country.crisisChoice ?? null,
  resolutionTurn: country.lastDefaultTurn ?? null,
  ratingBefore: country.creditRating,
  ratingAfter: currentSovereignCreditRating(country, turn),
  aftermath: projectSovereignDefaultAftermath(country, turn),
  realOutputChangePct: (sovereignDefaultGdpRetention(country, turn) - 1) * 100,
  modeledHistoricGdpCatchup: modelCatchup(country, input.currentTurn),
}));

console.log(
  JSON.stringify(
    {
      readOnly: true,
      snapshotTurn: input.currentTurn,
      turn,
      catchupAssumptions: "Hold baseline real output, prices and debt principal fixed.",
      countries,
    },
    null,
    2
  )
);
