/**
 * What follows when a people's republic leaves Moscow's treaties: a choice for
 * its own leaders, and one for Moscow. Built for the country concerned rather
 * than registered, because no other event may open them.
 */
import type { CrisisDecisionOption, CrisisTemplate } from "@/lib/db/types/crisis";
import type { CountryId } from "@/lib/constants/countriesCore";
import { fx } from "@/lib/crises/templateHelpers";

export const BLOC_BREAK_TURNS = 24;
/** How long Moscow's trade boycott of a country that left lasts. */
export const BLOC_BOYCOTT_TURNS = 96;

const HERO_IMAGE =
  "https://images.unsplash.com/photo-1591259622709-bdb033b4be2b?auto=format&fit=crop&w=1600&q=70";

const government = (swing: number, label: string) =>
  fx("flat", "approval", "government", "overall", swing, label);
const confidence = (swing: number, label: string) =>
  fx("flat", "metric", "economy", "investorConfidence", swing, label);

function oneDecision(input: {
  name: string;
  description: string;
  wireStart: string;
  wireEnd: string;
  question: string;
  options: Omit<CrisisDecisionOption, "nextNodeId">[];
}): CrisisTemplate {
  return {
    name: input.name,
    heroImage: HERO_IMAGE,
    description: input.description,
    scope: "country",
    countryIds: [],
    regionIds: [],
    durationTurns: BLOC_BREAK_TURNS,
    effects: [],
    wireMessageOnStart: input.wireStart,
    wireMessageOnEnd: input.wireEnd,
    interactionDefinition: {
      decisionTree: [
        {
          nodeId: "response",
          type: "choice",
          title: input.name,
          description: input.question,
          requiredRoles: ["headOfState"],
          timeLimitMinutes: null,
          options: input.options.map((option) => ({ ...option, nextNodeId: "terminal" })),
        },
        {
          nodeId: "terminal",
          type: "terminal",
          title: "Course set",
          description: "The government has chosen its course.",
          requiredRoles: ["any"],
          timeLimitMinutes: null,
        },
      ],
      autoResolveOnExpiry: true,
    },
  };
}

/** For the country that left. */
export function leavingTheBlocTemplate(): CrisisTemplate {
  return oneDecision({
    name: "Break with Moscow",
    description:
      "{location} has left the Mutual Assistance Treaties, the Warsaw Pact and COMECON. The country no longer has Moscow's protection, and has no other. Its people want to know where it stands now.",
    wireStart: "{location} has left Moscow's treaties and stands outside both blocs.",
    wireEnd: "The first weeks outside the eastern bloc are over.",
    question: "How does the government explain the break to the country and the world?",
    options: [
      {
        optionId: "neutrality",
        label: "Declare neutrality",
        description: "Promise to join neither side. This calms the country and business.",
        effects: [
          government(0.02, "Neutrality is popular at home"),
          confidence(0.01, "Business expects calm"),
        ],
      },
      {
        optionId: "national_road",
        label: "Rally the nation",
        description:
          "Present the break as national independence won. Popular, but it alarms business.",
        effects: [
          government(0.05, "Pride in national independence"),
          confidence(-0.03, "Fear of a clash with Moscow"),
        ],
      },
      {
        optionId: "reassure_party",
        label: "Reassure the party",
        description:
          "Insist that socialism is safe and little will change. It steadies business and disappoints the public.",
        effects: [
          government(-0.03, "The public expected more change"),
          confidence(0.03, "Continuity at the ministries"),
        ],
      },
    ],
  });
}

/** For Moscow. `name` is the display name of the country that left. */
export function losingAnAllyTemplate(countryId: CountryId, name: string): CrisisTemplate {
  return oneDecision({
    name: `${name} Leaves the Bloc`,
    description: `${name} has left the Mutual Assistance Treaties, the Warsaw Pact and COMECON. The other allies are watching to see what leaving costs.`,
    wireStart: `Moscow has lost an ally: ${name} is out of the eastern bloc.`,
    wireEnd: `Moscow has settled its answer to ${name}.`,
    question: `How does Moscow answer ${name}? The treaty no longer prevents a declaration of war, which remains a separate decision.`,
    options: [
      {
        optionId: "accept",
        label: "Accept the departure",
        description: "Let the country go. Trade carries on, and party hardliners are furious.",
        effects: [
          government(-0.04, "Hardliners call it surrender"),
          confidence(0.01, "Trade carries on"),
        ],
      },
      {
        optionId: "boycott",
        label: "Stop all trade",
        description: `Block all trade with ${name} for ${BLOC_BOYCOTT_TURNS} turns. It costs both countries their markets.`,
        effects: [government(0.02, "Moscow is seen to act")],
        action: {
          kind: "tradeBoycott",
          targetCountryId: countryId,
          durationTurns: BLOC_BOYCOTT_TURNS,
        },
      },
    ],
  });
}
