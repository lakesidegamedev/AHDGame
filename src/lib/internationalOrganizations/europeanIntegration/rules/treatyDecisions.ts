/**
 * What a national government may do about each European treaty, what an enacted
 * decision does to the ladder, and how computer-run parties choose. Pure rules:
 * callers supply the ladder and the turn.
 */
import {
  EUROPEAN_TREATIES,
  EUROPEAN_TREATY_IDS,
  accessionConsents,
  boundByCurrency,
  decideApplication,
  decideTreaty,
  eligibleSignatories,
  leaveTreaty,
  mayApply,
  openApplication,
  openTreaty,
  treatyRefusal,
  type EuropeanTreatyId,
  type IntegrationLadder,
} from "./integrationLadder";
import { getCountryDisplayName } from "@/lib/constants/countryClientConfig";
import type { CountryId } from "@/lib/constants/countriesCore";
import {
  easternIntegrationSupport,
  europeanIntegrationSupport,
  type EuropeanPartyPolicy,
} from "./partySupport";

export const TREATY_ACTIONS = [
  "propose",
  "ratify",
  "reject",
  "leave",
  "join",
  "admit",
  "refuse",
] as const;
export type TreatyAction = (typeof TREATY_ACTIONS)[number];

/** Maastricht is decided under its own dated rules, outside the ladder. */
export type LegislatedTreatyId = "maastricht" | EuropeanTreatyId;

export interface EuropeanTreatyOption {
  treaty: LegislatedTreatyId;
  action: TreatyAction;
  /** The country asking to join, for `admit` and `refuse`. */
  applicant?: string;
}

export const EUROPEAN_TREATY_NAMES: Readonly<Record<LegislatedTreatyId, string>> = {
  maastricht: "Maastricht Treaty",
  coal_steel: "Coal and Steel Community",
  defence_community: "European Defence Community",
  political_community: "European Political Community",
  economic_community: "European Economic Community",
  customs_union: "European Customs Union",
  monetary_system: "European Monetary System",
  single_market: "European Single Market",
  common_currency: "European Common Currency",
  federal_constitution: "European Federal Constitution",
  mutual_assistance: "Mutual Assistance Treaties",
  joint_planning: "Joint Planning Agreement",
  economic_union: "Socialist Economic Union",
  socialist_commonwealth: "Socialist Commonwealth",
};

const ACTION_VERBS: Readonly<Record<TreatyAction, string>> = {
  propose: "Propose",
  ratify: "Ratify",
  reject: "Reject",
  leave: "Leave",
  join: "Join",
  admit: "Admit",
  refuse: "Refuse",
};

export function treatyDecisionLabel(option: EuropeanTreatyOption): string {
  const name = `the ${EUROPEAN_TREATY_NAMES[option.treaty]}`;
  const verb = ACTION_VERBS[option.action];
  if (option.action !== "admit" && option.action !== "refuse") return `${verb} ${name}`;
  const applicant = option.applicant
    ? getCountryDisplayName(option.applicant as CountryId)
    : "the applicant";
  return `${verb} ${applicant} ${option.action === "admit" ? "to" : "entry to"} ${name}`;
}

export function isLadderTreaty(treaty: unknown): treaty is EuropeanTreatyId {
  return EUROPEAN_TREATY_IDS.some((id) => id === treaty);
}

export function isTreatyAction(action: unknown): action is TreatyAction {
  return TREATY_ACTIONS.some((known) => known === action);
}

export function mayTakeTreatyAction(
  ladder: IntegrationLadder,
  id: EuropeanTreatyId,
  countryId: string,
  action: TreatyAction,
  turn: number
): boolean {
  const record = ladder[id];
  const isParty = record?.parties.includes(countryId) === true;
  switch (action) {
    case "propose":
      return (
        treatyRefusal(ladder, id, turn) === null &&
        eligibleSignatories(ladder, id, turn).includes(countryId)
      );
    case "leave":
      return record?.status === "in_force" && isParty && !boundByCurrency(ladder, id, countryId);
    case "join":
      return mayApply(ladder, id, countryId, turn);
    case "admit":
    case "refuse": {
      const application = record?.application;
      return (
        application !== undefined &&
        accessionConsents(ladder, id, application.countryId).includes(countryId) &&
        application.decisions[countryId]?.approved !== (action === "admit")
      );
    }
    default:
      return (
        record?.status === "open" &&
        isParty &&
        record.decisions[countryId]?.approved !== (action === "ratify")
      );
  }
}

/** The option as a bill states it, naming the applicant it is about. */
export function treatyOption(
  ladder: IntegrationLadder,
  treaty: EuropeanTreatyId,
  action: TreatyAction
): EuropeanTreatyOption & { treaty: EuropeanTreatyId } {
  const applicant =
    action === "admit" || action === "refuse" ? ladder[treaty]?.application?.countryId : undefined;
  return { treaty, action, ...(applicant ? { applicant } : {}) };
}

export function treatyOptions(
  ladder: IntegrationLadder,
  countryId: string,
  turn: number
): EuropeanTreatyOption[] {
  return EUROPEAN_TREATY_IDS.flatMap((treaty) =>
    TREATY_ACTIONS.filter((action) =>
      mayTakeTreatyAction(ladder, treaty, countryId, action, turn)
    ).map((action) => treatyOption(ladder, treaty, action))
  );
}

/**
 * Apply an enacted decision. The world may have moved while the bill was being
 * voted: proposing a treaty another member already opened counts as consent, and
 * a decision that no longer applies changes nothing.
 */
export function applyTreatyAction(
  ladder: IntegrationLadder,
  id: EuropeanTreatyId,
  countryId: string,
  action: TreatyAction,
  decisionId: string,
  turn: number,
  applicant?: string
): IntegrationLadder {
  if (action === "join") return openApplication(ladder, id, countryId, turn);
  if (action === "admit" || action === "refuse") {
    // The bill was about one country. Consent never carries over to the next.
    if (!applicant || ladder[id]?.application?.countryId !== applicant) return ladder;
    return decideApplication(ladder, id, countryId, {
      approved: action === "admit",
      decisionId,
      turn,
    });
  }
  if (action === "leave") {
    return mayTakeTreatyAction(ladder, id, countryId, action, turn)
      ? leaveTreaty(ladder, id, countryId, turn)
      : ladder;
  }
  let next = ladder;
  if (action === "propose" && ladder[id]?.status !== "open") {
    if (!mayTakeTreatyAction(ladder, id, countryId, action, turn)) return ladder;
    next = openTreaty(ladder, id, turn);
  }
  return decideTreaty(next, id, countryId, { approved: action !== "reject", decisionId, turn });
}

/** How far above neutral a party must stand before it hands over this much. */
const SOVEREIGNTY_COST: Readonly<Record<EuropeanTreatyId, number>> = {
  coal_steel: 0,
  economic_community: 0,
  customs_union: 4,
  single_market: 4,
  monetary_system: 6,
  defence_community: 8,
  political_community: 12,
  common_currency: 12,
  federal_constitution: 24,
  mutual_assistance: 14,
  joint_planning: 4,
  economic_union: 8,
  socialist_commonwealth: 16,
};
/** Extra conviction needed to start a treaty rather than answer one. */
const PROPOSAL_MARGIN = 4;
/** Conviction an outsider needs before it asks to come in. */
const APPLICATION_MARGIN = 10;
/** Party support runs from -20 to 40. Below this, a government leaves what it is in. */
const WITHDRAWAL_SUPPORT = -10;

/** How a party sees the side of Europe a treaty belongs to. */
function blocSupport(treaty: LegislatedTreatyId, policy: EuropeanPartyPolicy): number {
  return treaty !== "maastricht" && EUROPEAN_TREATIES[treaty].bloc === "eastern"
    ? easternIntegrationSupport(policy)
    : europeanIntegrationSupport(policy);
}

/** Support for the treaty itself, before any question of ratifying or leaving. */
export function treatySupport(treaty: LegislatedTreatyId, policy: EuropeanPartyPolicy): number {
  const support = blocSupport(treaty, policy);
  return treaty === "maastricht" ? support : support - SOVEREIGNTY_COST[treaty];
}

/** Whether an action takes European integration further. */
export function favoursTreaty(action: TreatyAction): boolean {
  return action !== "reject" && action !== "leave" && action !== "refuse";
}

export interface NationalTreatyDecision {
  kind: "treaty";
  treaty: EuropeanTreatyId;
  action: TreatyAction;
  applicant?: string;
  reasons: string[];
}

function decision(
  ladder: IntegrationLadder,
  treaty: EuropeanTreatyId,
  action: TreatyAction
): NationalTreatyDecision {
  const inFavour = favoursTreaty(action);
  return {
    kind: "treaty",
    ...treatyOption(ladder, treaty, action),
    reasons: [
      inFavour
        ? "The governing party favors shared institutions over national discretion here."
        : "The governing party favors keeping these powers national.",
      "The decision remains subject to the ordinary parliamentary vote.",
    ],
  };
}

export function selectPartyTreatyAction(input: {
  ladder: IntegrationLadder;
  countryId: string;
  policy: EuropeanPartyPolicy;
  turn: number;
}): NationalTreatyDecision | null {
  const { ladder, countryId, policy, turn } = input;
  if (!Number.isFinite(policy.economic) || !Number.isFinite(policy.social)) return null;
  const may = (id: EuropeanTreatyId, action: TreatyAction) =>
    mayTakeTreatyAction(ladder, id, countryId, action, turn);
  // An open question first, then withdrawal from the top down, then something new.
  for (const treaty of EUROPEAN_TREATY_IDS) {
    const action = treatySupport(treaty, policy) > 0 ? "ratify" : "reject";
    if (may(treaty, action)) return decision(ladder, treaty, action);
    const answer = treatySupport(treaty, policy) > 0 ? "admit" : "refuse";
    const answered = ladder[treaty]?.application?.decisions[countryId] !== undefined;
    if (!answered && may(treaty, answer)) return decision(ladder, treaty, answer);
  }
  const held = [...EUROPEAN_TREATY_IDS]
    .reverse()
    .find((treaty) => blocSupport(treaty, policy) < WITHDRAWAL_SUPPORT && may(treaty, "leave"));
  if (held) return decision(ladder, held, "leave");
  for (const treaty of EUROPEAN_TREATY_IDS) {
    if (treatySupport(treaty, policy) > PROPOSAL_MARGIN && may(treaty, "propose"))
      return decision(ladder, treaty, "propose");
  }
  for (const treaty of EUROPEAN_TREATY_IDS) {
    if (treatySupport(treaty, policy) > APPLICATION_MARGIN && may(treaty, "join"))
      return decision(ladder, treaty, "join");
  }
  return null;
}
