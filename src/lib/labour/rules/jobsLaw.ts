/**
 * What the employment and regional opportunity law does to real jobs. Funded
 * delivery buys public jobs or better matching; its price is the budget cost,
 * a slower rollout for the larger programs, and the inflation that already
 * follows unemployment below its neutral rate. No option removes a job.
 */
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import profiles from "@/lib/resetLegislation/provisionalBalanceProfiles.json";
import type { EmploymentPolicy } from "./employment";

export const JOBS_LAW_FAMILY = "L06";

const CHOICES = ["far_left", "center_left", "center", "center_right", "far_right"] as const;
type JobsLawChoice = (typeof CHOICES)[number];

interface JobsLawOption {
  /** Share of the money paid out as wages for jobs that would not otherwise exist. */
  payroll: number;
  /** Help getting jobseekers into vacancies, 0 to 1. */
  matching: number;
  rolloutTurns: number;
  note: string;
}

const OPTIONS: Readonly<Record<JobsLawChoice, JobsLawOption>> = {
  far_left: {
    payroll: 0.6,
    matching: 0.4,
    rolloutTurns: TURNS_PER_YEAR,
    note: "Hires jobseekers directly. Most jobs of any option and the highest cost, with a full year to roll out.",
  },
  center_left: {
    payroll: 0.3,
    matching: 0.8,
    rolloutTurns: TURNS_PER_YEAR / 2,
    note: "Some funded jobs and the best retraining. Takes half a year to roll out.",
  },
  center: {
    payroll: 0.2,
    matching: 0.5,
    rolloutTurns: TURNS_PER_YEAR / 2,
    note: "A few supported jobs and steady placement help. Takes half a year to roll out.",
  },
  center_right: {
    payroll: 0.2,
    matching: 0.3,
    rolloutTurns: TURNS_PER_YEAR / 4,
    note: "Pays for private jobs that last. Cheap and quick, with a small effect on unemployment.",
  },
  far_right: {
    payroll: 0.05,
    matching: 0.1,
    rolloutTurns: TURNS_PER_YEAR / 4,
    note: "Cheapest and quickest. Most of the money goes to jobs firms would have created anyway.",
  },
};

const ALLOCATION_FACTORS =
  profiles.find((profile) => profile.familyId === JOBS_LAW_FAMILY)?.allocationFactors ?? [];

const isJobsLawChoice = (choice: string | undefined): choice is JobsLawChoice =>
  CHOICES.some((candidate) => candidate === choice);
const costFactor = (choice: string | undefined): number =>
  isJobsLawChoice(choice) ? (ALLOCATION_FACTORS[CHOICES.indexOf(choice)] ?? 0) : 0;
const share = (value: number): number =>
  Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;

/** Plain sentence for the law screen; null for options without a program. */
export function jobsLawNote(choice: string): string | null {
  return isJobsLawChoice(choice)
    ? `${OPTIONS[choice].note} Prices rise faster once unemployment is under 5%.`
    : null;
}

export interface JobsLawInput {
  choice: string | undefined;
  /** The choice in force when the world opened, already part of opening employment. */
  openingChoice: string | undefined;
  annualAllocation: number;
  /** Funded delivery this turn, 0 to 1. */
  delivery: number;
  effectiveTurn: number;
  turn: number;
}

/** Jobs support added on top of the law the world opened with. */
export function jobsLawSupport(
  input: JobsLawInput
): Pick<EmploymentPolicy, "matching" | "publicEmploymentAnnual"> {
  const none = { matching: 0, publicEmploymentAnnual: 0 };
  if (!isJobsLawChoice(input.choice) || input.effectiveTurn > input.turn) return none;
  const option = OPTIONS[input.choice];
  const opening = isJobsLawChoice(input.openingChoice) ? OPTIONS[input.openingChoice] : null;
  const strength =
    share(input.delivery) * share((input.turn - input.effectiveTurn + 1) / option.rolloutTurns);
  const factor = costFactor(input.choice);
  // The opening program's share of the bill bought jobs that already exist.
  const added = factor > 0 ? share(1 - costFactor(input.openingChoice) / factor) : 0;
  const allocation = Number.isFinite(input.annualAllocation)
    ? Math.max(0, input.annualAllocation)
    : 0;
  return {
    matching: Math.max(0, option.matching - (opening?.matching ?? 0)) * strength,
    publicEmploymentAnnual: allocation * added * option.payroll * strength,
  };
}
