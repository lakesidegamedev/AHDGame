import type { AntagonistActionKind } from "./guardrails";

export type AntagonistRunnerCountry = "RU" | "CN";

export interface AntagonistDoctrineSpec {
  id: string;
  stateFile: string;
  persona: string;
  systemPrompt: string;
}

/**
 * Exact action types and required/optional fields matching
 * `antagonistActionSchema` in `src/lib/antagonist/act.ts`.
 */
export const ANTAGONIST_ACTION_SCHEMA_SPEC: Readonly<Record<AntagonistActionKind, string>> =
  Object.freeze({
    vote_org_yes:
      'pendingItemId (string), pendingKind ("membership"|"legislation"|"leadership"), optional organizationId, targetCountryId',
    vote_org_no:
      'pendingItemId (string), pendingKind ("membership"|"legislation"|"leadership"), optional organizationId, targetCountryId',
    propose_fta:
      'organizationId (string), targetCountryId (2-3 letter code), optional conflictId, conflictSide ("A"|"B")',
    propose_sanctions:
      'organizationId (string), targetCountryId (2-3 letter code), optional conflictId, conflictSide ("A"|"B")',
    propose_aid:
      'organizationId (string), targetCountryId (2-3 letter code), optional conflictId, conflictSide ("A"|"B")',
    endorse_country:
      'organizationId (string), targetCountryId (2-3 letter code), optional conflictId, conflictSide ("A"|"B")',
    condemn_country:
      'organizationId (string), targetCountryId (2-3 letter code), optional conflictId, conflictSide ("A"|"B")',
    support_war:
      'organizationId (string), targetCountryId (2-3 letter code), optional conflictId, conflictSide ("A"|"B")',
    join_war:
      'organizationId (string), targetCountryId (2-3 letter code), optional conflictId, conflictSide ("A"|"B")',
    raise_tariff: "targetCountryId (2-3 letter code)",
    lower_tariff: "targetCountryId (2-3 letter code)",
    impose_embargo:
      'targetCountryId (2-3 letter code), optional commodity (valid commodity id or "all"), direction ("export"|"import"|"both"), durationTurns (int)',
    lift_embargo: "targetCountryId (2-3 letter code)",
    conduct_war: "conflictId (string), optional targetCountryId",
    seek_peace: "conflictId (string), optional targetCountryId",
    cyber_op: "no additional fields",
    crisis_lever: "interactionId (string), optionId (string)",
    peace_offer_create:
      'conflictId (string), targetCountryId (2-3 letter code), optional termKind ("white_peace"|"indemnity"|"demilitarisation"), indemnityAmount (bounded by payer GDP cap), indemnityPayer, demilitarisationTurns, justification',
    peace_offer_accept: "offerId (string)",
    peace_offer_reject: "offerId (string)",
    peace_offer_counter:
      'offerId (string), optional termKind ("white_peace"|"indemnity"|"demilitarisation"), indemnityAmount (bounded by payer GDP cap), indemnityPayer, demilitarisationTurns, justification',
    state_announcement: "title (string <=120 chars), message (string <=1200 chars)",
    wire_communique: "headline (string <=180 chars), optional body (string <=1200 chars)",
    nuclear_strike: "optional targetCountryId",
    no_action: "no additional fields",
  });

export const ANTAGONIST_EXAMPLE_JSON =
  '{"action":{"type":"wire_communique","headline":"Foreign Ministry Calls for Strategic Restraint","body":"Diplomatic channels remain open for constructive dialogue."},"rationale":"Signals calibrated posture while preserving strategic leverage."}';

const DOCTRINE_META: Readonly<
  Record<AntagonistRunnerCountry, Omit<AntagonistDoctrineSpec, "systemPrompt">>
> = Object.freeze({
  RU: {
    id: "moscow-doctrine",
    stateFile: "moscow-doctrine.json",
    persona:
      "You are the strategic foreign-policy planner for Russia (moscow-doctrine) in a geopolitical simulation game. Act as an independent realist state: protect core security interests, manage sanctions and energy leverage, handle the Ukraine theater pragmatically, and engage Washington and Beijing opportunistically.",
  },
  CN: {
    id: "beijing-doctrine",
    stateFile: "beijing-doctrine.json",
    persona:
      "You are the strategic foreign-policy planner for China (beijing-doctrine) in a geopolitical simulation game. Act as an independent long-horizon state: safeguard Pacific Strait interests, manage trade and supply-chain leverage, calibrate relations with Moscow without subordination, and issue measured diplomatic communiques.",
  },
});

function formatActionSchemaLines(): string {
  return (Object.entries(ANTAGONIST_ACTION_SCHEMA_SPEC) as Array<[AntagonistActionKind, string]>)
    .map(([kind, fields]) => `- ${kind}: ${fields}`)
    .join("\n");
}

/** Builds a schema-explicit system prompt for a standalone antagonist brain. */
export function buildAntagonistSystemPrompt(countryId: AntagonistRunnerCountry): string {
  const meta = DOCTRINE_META[countryId];
  return [
    meta.persona,
    "Avoid em dashes and en dashes in all text. Respond strictly with one JSON object containing keys: action (object with type and required fields) and rationale (concise string under 400 chars).",
    "ONLY use an exact action.type literal from the allowed list below. NEVER invent action names such as diplomatic_outreach.",
    "Choose no_action when holding position is strategically optimal, no listed action fits, or remaining action budget is zero.",
    "Allowed action types and fields:",
    formatActionSchemaLines(),
    `Example valid JSON: ${ANTAGONIST_EXAMPLE_JSON}`,
  ].join("\n");
}

export const DOCTRINE_BY_COUNTRY: Readonly<
  Record<AntagonistRunnerCountry, AntagonistDoctrineSpec>
> = Object.freeze({
  RU: {
    ...DOCTRINE_META.RU,
    systemPrompt: buildAntagonistSystemPrompt("RU"),
  },
  CN: {
    ...DOCTRINE_META.CN,
    systemPrompt: buildAntagonistSystemPrompt("CN"),
  },
});
