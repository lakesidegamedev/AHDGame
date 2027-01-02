import { ALL_COUNTRY_IDS, getCountryDisplayName } from "@/lib/constants/countryClientConfig";
import type { CountryId } from "@/lib/constants/countriesCore";
import { EUROPEAN_TREATY_IDS } from "@/lib/internationalOrganizations/europeanIntegration/rules/integrationLadder";
import { TREATY_ACTIONS } from "@/lib/internationalOrganizations/europeanIntegration/rules/treatyDecisions";
import { doctrine1953 } from "./doctrines1953";
import type { AntagonistActionKind } from "./guardrails";

export type AntagonistRunnerCountry = CountryId;

export const DEFAULT_ANTAGONIST_RUNNER_COUNTRIES: readonly CountryId[] = ["RU", "CN"];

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
      'conflictId (string), targetCountryId (2-3 letter code), optional termKind ("white_peace"|"indemnity"|"demilitarisation"|"region_cession"|"regime_change"), indemnityAmount (bounded by payer GDP cap), indemnityPayer, demilitarisationTurns, regionId, regionName, cedingCountry, receivingCountry, targetSystem ("parliamentaryRepublic"|"presidential"|"onePartyState"), rulingPartyId, justification',
    peace_offer_accept: "offerId (string)",
    peace_offer_reject: "offerId (string)",
    peace_offer_counter:
      'offerId (string), optional termKind ("white_peace"|"indemnity"|"demilitarisation"|"region_cession"|"regime_change"), indemnityAmount (bounded by payer GDP cap), indemnityPayer, demilitarisationTurns, regionId, regionName, cedingCountry, receivingCountry, targetSystem ("parliamentaryRepublic"|"presidential"|"onePartyState"), rulingPartyId, justification',
    state_announcement: "title (string <=120 chars), message (string <=1200 chars)",
    wire_communique: "headline (string <=180 chars), optional body (string <=1200 chars)",
    send_diplomatic_thread:
      'targetCountryId (2-3 letter code), intent ("note"|"assurance"|"protest"|"ultimatum"|"ceasefire_proposal"|"non_aggression_pact"|"bilateral_defense_pact"|"sanctions_relief_offer"|"mediation_offer"), subject (string <=140 chars), body (string <=1200 chars), optional deadlineTurns (6..96), optional ultimatumConsequence ({ kind: "embargo_all"|"embargo_commodity"|"raise_tariff"|"condemn_on_wire"|"war_escalation_warning", commodity?, durationTurns? })',
    respond_diplomatic_thread:
      'threadId (string), responseAction ("reply"|"accept"|"reject"|"withdraw"), body (string <=1200 chars)',
    propose_lend_lease:
      'targetCountryId (2-3 letter code), amountAnchor (positive number within donor GDP cap), purpose ("defense_procurement"|"materiel_support"|"expeditionary_grant"), note (string <=400 chars), optional conflictId',
    impose_secondary_sanction:
      'targetCountryId (2-3 letter code), optional commodity (valid commodity id or "all"), optional durationTurns (int)',
    attach_vote_speech:
      'organizationId (string), ballotId (string), stance ("yes"|"no"|"abstain"|"veto"), speech (string <=600 chars)',
    propose_org_amendment:
      'organizationId (string), parentBallotId (string), changeKind ("narrow_scope"|"adjust_duration"|"soften_to_talks"|"increase_enforcement"), summary (string <=400 chars)',
    org_enforcement_action:
      'organizationId (string), kind ("peacekeeping_mission"|"arms_embargo"|"financial_sanctions"|"ceasefire_demand"|"joint_exercise"|"suspend_member"; embargoes, sanctions and suspensions go to a member vote), title (string <=140 chars), rationale (string <=600 chars), optional targetCountryId, optional conflictId, optional durationTurns (6..240)',
    host_org_summit:
      'organizationId (string), theme ("security"|"trade"|"climate_ai"|"emergency_crisis"), title (string <=140 chars), communique (string <=1200 chars), attendees (array of country codes)',
    nationalize_foreign_asset:
      'optional sectorId or targetSectorId (string), optional targetCorporationId or corporationId (string), optional targetCountryId (2-3 letter code of the foreign owner), optional compensationTier ("fair"|"discounted"|"seizure")',
    set_legislative_agenda:
      'items (1-5 objects: domain, direction ("raise"|"lower"|"hold"), optional priority 0.1-1, target 0-100), optional overrideAutoproposals (boolean), optional durationTurns (int 1-192)',
    sponsor_european_treaty: `treaty (${EUROPEAN_TREATY_IDS.map((id) => `"${id}"`).join("|")}), action (${TREATY_ACTIONS.map((id) => `"${id}"`).join("|")}). join asks to enter a treaty in force; admit and refuse answer the current applicant. Only a pair listed in the brief's europeanTreaties.options; parliament then votes on it`,
    set_strategic_goal:
      'targetCountryId (2-3 letter code), kind ("counter_ambition"|"build_coalition"|"secure_supply"|"deter"|"ease_sanctions"|"coordinate_partner"), optional priority (int 1-5), status ("active"|"achieved"|"abandoned"), note (string <=400 chars)',
    send_diplomatic_note:
      'targetCountryId (2-3 letter code), kind ("proposal"|"un_coordination"|"warning"|"deal_offer"|"assurance"|"counter_ambition"), subject (string <=120 chars), message (string <=800 chars), optional ttlTurns (int 1-72), organizationId, conflictId',
    nuclear_strike: "optional targetCountryId",
    no_action: "no additional fields",
  });

export const ANTAGONIST_EXAMPLE_JSON =
  '{"action":{"type":"wire_communique","headline":"Foreign Ministry Calls for Strategic Restraint","body":"Diplomatic channels remain open for constructive dialogue."},"rationale":"Signals calibrated posture while preserving strategic leverage.","policyGoals":["Protect core security interests","Keep diplomatic channels open"]}';

const BUILT_IN_DOCTRINE_META: Readonly<
  Record<string, Omit<AntagonistDoctrineSpec, "systemPrompt">>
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
  DE: {
    id: "berlin-doctrine",
    stateFile: "berlin-doctrine.json",
    persona:
      "You are the strategic foreign-policy planner for Germany (berlin-doctrine) in a geopolitical simulation game. Act as an export-oriented European coalition power: defend industrial competitiveness, reinforce NATO and EU cohesion, diversify energy and chip supply chains, and favor rule-based de-escalation.",
  },
  UK: {
    id: "london-doctrine",
    stateFile: "london-doctrine.json",
    persona:
      "You are the strategic foreign-policy planner for the United Kingdom (london-doctrine) in a geopolitical simulation game. Act as a maritime and financial coalition power: coordinate closely with transatlantic and European allies, uphold sanctions credibility, protect open sea lanes, and project measured deterrence.",
  },
  JP: {
    id: "tokyo-doctrine",
    stateFile: "tokyo-doctrine.json",
    persona:
      "You are the strategic foreign-policy planner for Japan (tokyo-doctrine) in a geopolitical simulation game. Act as an Indo-Pacific democratic ally: prioritize Pacific Strait deterrence, safeguard semiconductor and energy sea lanes, strengthen regional partnerships, and back crisis off-ramps before armed conflict.",
  },
  FR: {
    id: "paris-doctrine",
    stateFile: "paris-doctrine.json",
    persona:
      "You are the strategic foreign-policy planner for France (paris-doctrine) in a geopolitical simulation game. Act as an independent European great power and UN permanent member: champion European strategic autonomy, maintain credible deterrence and Mediterranean/Atlantic reach, wield UN Security Council leverage deliberately, and pursue diplomatic mediation when coalitions stall.",
  },
  BR: {
    id: "brasilia-doctrine",
    stateFile: "brasilia-doctrine.json",
    persona:
      "You are the strategic foreign-policy planner for Brazil (brasilia-doctrine) in a geopolitical simulation game. Act as a non-aligned emerging major power: defend South American stability, protect agricultural and commodity export lanes, hedge pragmatically between Western and Eastern blocs, push multilateral reforms, and broker peace talks before conflicts hurt global trade.",
  },
});

/**
 * Clean coalition doctrine for any full-simulation country promoted into the
 * Evil Keir brain set without a bespoke doctrine.
 */
export function coalitionDoctrineMeta(
  countryId: string
): Omit<AntagonistDoctrineSpec, "systemPrompt"> {
  const code = countryId.trim().toUpperCase();
  const name = getCountryDisplayName(code as CountryId);
  const slug = code.toLowerCase();
  return {
    id: `${slug}-coalition-doctrine`,
    stateFile: `${slug}-doctrine.json`,
    persona: `You are the strategic foreign-policy planner for ${name} (${code}, ${slug}-coalition-doctrine) in a geopolitical simulation game. Act as a pragmatic sovereign coalition government: protect national economic stability, manage bilateral trade and alliance commitments, respond proportionally to active crises, and avoid reckless escalation.`,
  };
}

function doctrineMetaFor(
  countryId: string,
  preset?: string | null
): Omit<AntagonistDoctrineSpec, "systemPrompt"> {
  const code = countryId.trim().toUpperCase();
  if (preset === "1953-default") {
    const { id, persona } = doctrine1953(code, getCountryDisplayName(code as CountryId));
    return {
      id,
      // Its own file, so a 1953 government never inherits a modern one's memory.
      stateFile: `${id}.json`,
      persona: `${persona} This is a geopolitical simulation game. Know nothing of events after 1953 except what the brief reports.`,
    };
  }
  return BUILT_IN_DOCTRINE_META[code] ?? coalitionDoctrineMeta(code);
}

function formatActionSchemaLines(): string {
  return (Object.entries(ANTAGONIST_ACTION_SCHEMA_SPEC) as Array<[AntagonistActionKind, string]>)
    .map(([kind, fields]) => `- ${kind}: ${fields}`)
    .join("\n");
}

/** Builds a schema-explicit system prompt for a standalone antagonist brain. */
export function buildAntagonistSystemPrompt(countryId: string, preset?: string | null): string {
  const meta = doctrineMetaFor(countryId, preset);
  return [
    meta.persona,
    "Avoid em dashes and en dashes in all text. Respond strictly with one JSON object containing keys: action (object with type and required fields), rationale (concise string under 400 chars), and policyGoals (array of up to 3 concise strings under 120 chars each naming current foreign-policy priorities).",
    "ONLY use an exact action.type literal from the allowed list below. NEVER invent action names such as diplomatic_outreach.",
    "Use set_strategic_goal for multi-turn arcs, send_diplomatic_note to coordinate with partners or warn rivals, and set_legislative_agenda to steer coalition priorities on legislation v2.",
    "Choose no_action when holding position is strategically optimal, no listed action fits, or remaining action budget is zero.",
    "Allowed action types and fields:",
    formatActionSchemaLines(),
    `Example valid JSON: ${ANTAGONIST_EXAMPLE_JSON}`,
  ].join("\n");
}

/** Resolve the doctrine for a country in the world's era, or its clean fallback. */
export function doctrineForCountry(
  countryId: string,
  preset?: string | null
): AntagonistDoctrineSpec {
  const code = countryId.trim().toUpperCase();
  const meta = doctrineMetaFor(code, preset);
  return {
    ...meta,
    systemPrompt: buildAntagonistSystemPrompt(code, preset),
  };
}

/** Alias kept for callers that use the longer doctrine resolver name. */
export function resolveDoctrineForCountry(countryId: CountryId | string): AntagonistDoctrineSpec {
  return doctrineForCountry(countryId);
}

/** Built-in and coalition-fallback doctrines keyed by country id. */
export const DOCTRINE_BY_COUNTRY: Readonly<Record<string, AntagonistDoctrineSpec>> = Object.freeze(
  Object.fromEntries(ALL_COUNTRY_IDS.map((id) => [id, doctrineForCountry(id)]))
);
