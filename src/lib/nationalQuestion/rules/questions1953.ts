/**
 * National questions and traits for the 1953 world.
 *
 * Content rules: describe institutions, laws and circumstances, never a
 * people's character; give each side its strongest honest case and a real cost;
 * name no living or historical politician; `basis` records the history relied on.
 */
import type { CountryId } from "@/lib/constants/countriesCore";
import type { EuropeanTreatyId } from "@/lib/internationalOrganizations/europeanIntegration/rules/integrationLadder";
import {
  ZONE_STRENGTH,
  questionSide,
  questionZone,
  type QuestionSide,
  type QuestionState,
} from "./ladder";

export type NationalEffectKey = "approval" | "investorConfidence" | "productivityGrowth";
export type NationalEffects = Partial<Record<NationalEffectKey, number>>;

export interface QuestionSideDef {
  name: string;
  /** The best case its supporters make. */
  argument: string;
  /** Felt in full only at the far end. */
  effects: NationalEffects;
  /** Trait gained when a crisis at this end is settled. */
  settlesInto: string;
}

export interface NationalTraitDef {
  id: string;
  name: string;
  description: string;
  effects: NationalEffects;
  /** What changes or removes it, in words a player can act on. */
  changedBy: string;
}

/** A country's own event. Every choice pulls the question one way or the other. */
export interface QuestionEventDef {
  id: string;
  title: string;
  description: string;
  choices: readonly { label: string; toward: QuestionSide; effects: NationalEffects }[];
}

export interface NationalQuestionDef {
  title: string;
  prompt: string;
  opening: number;
  left: QuestionSideDef;
  right: QuestionSideDef;
  /** Treaties that pull toward a side while the country belongs to them. */
  treatyPull: Partial<Record<EuropeanTreatyId, QuestionSide>>;
  startingTraits: readonly string[];
  /** Every trait this country can hold. */
  traits: readonly NationalTraitDef[];
  events: readonly QuestionEventDef[];
  basis: string;
}

export const NATIONAL_QUESTIONS_1953: Partial<Record<CountryId, NationalQuestionDef>> = {
  IT: {
    title: "The Opening",
    prompt: "The center can no longer govern alone. Which side should it open to?",
    opening: 5,
    left: {
      name: "Opening to the left",
      argument: "Bringing in the socialists gives workers a stake in the republic.",
      effects: { approval: 0.03, investorConfidence: -0.03 },
      settlesInto: "it_reform_coalition",
    },
    right: {
      name: "Opening to the right",
      argument: "Conservative allies give the government a firm majority and calm business.",
      effects: { approval: -0.03, investorConfidence: 0.03 },
      settlesInto: "it_conservative_pact",
    },
    treatyPull: {},
    startingTraits: ["it_divided_south", "it_fragile_majorities"],
    traits: [
      {
        id: "it_divided_south",
        name: "Divided South",
        description: "Industry, roads and schools are concentrated in the north.",
        effects: { productivityGrowth: -0.2 },
        changedBy: "Sustained public investment in the southern regions.",
      },
      {
        id: "it_fragile_majorities",
        name: "Fragile Majorities",
        description: "Cabinets depend on several small partners who can each walk out.",
        effects: { investorConfidence: -0.01 },
        changedBy: "Settling the Opening in either direction.",
      },
      {
        id: "it_reform_coalition",
        name: "Reform Coalition",
        description: "A center-left majority with a mandate for schools, housing and planning.",
        effects: { approval: 0.02, investorConfidence: -0.01 },
        changedBy: "Settling the Opening to the right.",
      },
      {
        id: "it_conservative_pact",
        name: "Conservative Pact",
        description: "A steady majority that business trusts and the unions oppose.",
        effects: { approval: -0.01, investorConfidence: 0.02 },
        changedBy: "Settling the Opening to the left.",
      },
    ],
    events: [
      {
        id: "it_land_occupations",
        title: "Farmhands Occupy Idle Estates",
        description: "Laborers in the south have begun farming land its owners left empty.",
        choices: [
          {
            label: "Speed up land reform",
            toward: "left",
            effects: { approval: 0.02, investorConfidence: -0.01 },
          },
          {
            label: "Protect the owners",
            toward: "right",
            effects: { approval: -0.01, investorConfidence: 0.02 },
          },
        ],
      },
      {
        id: "it_factory_talks",
        title: "Factory Councils Ask for a Voice",
        description: "Workers in the northern plants want a say over pace and layoffs.",
        choices: [
          {
            label: "Bring both sides to the table",
            toward: "left",
            effects: { approval: 0.02, investorConfidence: -0.01 },
          },
          {
            label: "Leave it to the employers",
            toward: "right",
            effects: { approval: -0.01, investorConfidence: 0.01 },
          },
        ],
      },
    ],
    basis:
      "The June 1953 election left the centrist coalition short of its bonus majority; the opening to the left followed a decade later. The southern development fund dates from 1950.",
  },
  FR: {
    title: "The Republic's Center of Gravity",
    prompt: "Should the Assembly make and break governments, or should the executive lead?",
    opening: -45,
    left: {
      name: "Rule of the Assembly",
      argument: "Deputies answer to the voters, so no single leader can override them.",
      effects: { approval: 0.03, investorConfidence: -0.03 },
      settlesInto: "fr_assembly_republic",
    },
    right: {
      name: "Strong executive",
      argument: "A government that lasts can finish what it starts.",
      effects: { approval: -0.02, investorConfidence: 0.03 },
      settlesInto: "fr_executive_republic",
    },
    treatyPull: {},
    startingTraits: ["fr_revolving_governments", "fr_national_planning"],
    traits: [
      {
        id: "fr_revolving_governments",
        name: "Revolving Governments",
        description: "Cabinets rarely survive long enough to see their programs through.",
        effects: { investorConfidence: -0.02 },
        changedBy: "Settling the Republic's Center of Gravity in either direction.",
      },
      {
        id: "fr_national_planning",
        name: "National Planning",
        description: "A small planning office steers investment into key industries.",
        effects: { productivityGrowth: 0.2 },
        changedBy: "Repealing national planning by law.",
      },
      {
        id: "fr_assembly_republic",
        name: "Assembly Republic",
        description: "Parties have agreed rules that let coalitions last.",
        effects: { approval: 0.02 },
        changedBy: "Settling the question for a strong executive.",
      },
      {
        id: "fr_executive_republic",
        name: "Executive Republic",
        description: "The constitution now puts the initiative with the executive.",
        effects: { approval: -0.01, investorConfidence: 0.02 },
        changedBy: "Settling the question for the Assembly.",
      },
    ],
    events: [
      {
        id: "fr_cabinet_falls",
        title: "Another Budget, Another Crisis",
        description:
          "The Assembly has rejected the finance bill, and the cabinet asks for special powers.",
        choices: [
          {
            label: "Let the Assembly rewrite it",
            toward: "left",
            effects: { approval: 0.01, investorConfidence: -0.02 },
          },
          {
            label: "Grant special powers",
            toward: "right",
            effects: { approval: -0.02, investorConfidence: 0.02 },
          },
        ],
      },
      {
        id: "fr_civil_service_strike",
        title: "Public Services on Strike",
        description: "Post and rail workers have walked out over pensions decided by decree.",
        choices: [
          {
            label: "Reopen the debate in parliament",
            toward: "left",
            effects: { approval: 0.02, investorConfidence: -0.01 },
          },
          {
            label: "Stand by the decrees",
            toward: "right",
            effects: { approval: -0.02, investorConfidence: 0.02 },
          },
        ],
      },
    ],
    basis:
      "Fourth Republic cabinets lasted months on average; the 1953 presidential vote took thirteen ballots; the 1958 constitution moved power to the executive. The planning commission dates from 1946.",
  },
  PL: {
    title: "The Polish Road",
    prompt: "Should Poland follow Moscow's model closely, or find its own way?",
    opening: -65,
    left: {
      name: "Moscow's line",
      argument: "The alliance guarantees the western border and supplies heavy industry.",
      effects: { approval: -0.04, productivityGrowth: 0.2 },
      settlesInto: "pl_fraternal_state",
    },
    right: {
      name: "National road",
      argument: "Socialism will only last if it respects farmers, the Church and Polish needs.",
      effects: { approval: 0.04, productivityGrowth: -0.2 },
      settlesInto: "pl_own_road",
    },
    treatyPull: {
      mutual_assistance: "left",
      joint_planning: "left",
      economic_union: "left",
      socialist_commonwealth: "left",
    },
    startingTraits: ["pl_church_and_state", "pl_rebuilding"],
    traits: [
      {
        id: "pl_church_and_state",
        name: "Church and State at Odds",
        description: "The Church keeps wide public loyalty and the state restricts it.",
        effects: { approval: -0.02 },
        changedBy: "Settling the Polish Road as a national road.",
      },
      {
        id: "pl_rebuilding",
        name: "Rebuilding from Ruins",
        description: "Warsaw and the western cities are still being rebuilt after the war.",
        effects: { productivityGrowth: 0.1 },
        changedBy: "Fades as reconstruction is completed.",
      },
      {
        id: "pl_fraternal_state",
        name: "Closest Ally",
        description: "Moscow's firmest partner, with its credits and its orders.",
        effects: { approval: -0.02, productivityGrowth: 0.1 },
        changedBy: "Settling the question for a national road.",
      },
      {
        id: "pl_own_road",
        name: "A Road of Its Own",
        description: "Private farms stay, and the Church has room to work.",
        effects: { approval: 0.02 },
        changedBy: "Settling the question for Moscow's line.",
      },
    ],
    events: [
      {
        id: "pl_parish_schools",
        title: "Parents Petition for Religious Lessons",
        description:
          "Thousands have signed letters asking for religion classes to return to schools.",
        choices: [
          {
            label: "Refuse the petitions",
            toward: "left",
            effects: { approval: -0.02, productivityGrowth: 0.1 },
          },
          {
            label: "Allow lessons after hours",
            toward: "right",
            effects: { approval: 0.02, productivityGrowth: -0.1 },
          },
        ],
      },
      {
        id: "pl_grain_quotas",
        title: "Farmers Miss the Grain Quota",
        description: "Villages say compulsory deliveries leave them too little to live on.",
        choices: [
          {
            label: "Enforce the quota",
            toward: "left",
            effects: { approval: -0.02, productivityGrowth: 0.1 },
          },
          {
            label: "Lower the quota",
            toward: "right",
            effects: { approval: 0.02, productivityGrowth: -0.1 },
          },
        ],
      },
    ],
    basis:
      "The state took control of Church appointments and detained the primate in 1953; collectivization was largely abandoned after October 1956.",
  },
  YU: {
    title: "Center and Republics",
    prompt: "How much should Belgrade decide, and how much the six republics?",
    opening: -25,
    left: {
      name: "Federal center",
      argument: "One plan can move money from richer republics to poorer ones.",
      effects: { approval: -0.02, investorConfidence: 0.02 },
      settlesInto: "yu_strong_federation",
    },
    right: {
      name: "The republics",
      argument: "Decisions made close to home are better informed and more widely accepted.",
      effects: { approval: 0.02, investorConfidence: -0.02 },
      settlesInto: "yu_league_of_republics",
    },
    treatyPull: {},
    startingTraits: ["yu_workers_councils", "yu_between_blocs"],
    traits: [
      {
        id: "yu_workers_councils",
        name: "Workers' Councils",
        description: "Employees elect the bodies that oversee their enterprises.",
        effects: { approval: 0.02, productivityGrowth: -0.1 },
        changedBy: "Repealing self-management by law.",
      },
      {
        id: "yu_between_blocs",
        name: "Between the Blocs",
        description: "Outside Moscow's alliance since 1948, and not part of the West's.",
        effects: { investorConfidence: -0.01 },
        changedBy: "Joining either side's treaties.",
      },
      {
        id: "yu_strong_federation",
        name: "Strong Federation",
        description: "Federal funds and federal plans take priority.",
        effects: { approval: -0.01, investorConfidence: 0.02 },
        changedBy: "Settling the question for the republics.",
      },
      {
        id: "yu_league_of_republics",
        name: "League of Republics",
        description: "The republics hold most powers and settle disputes between them.",
        effects: { approval: 0.02, investorConfidence: -0.01 },
        changedBy: "Settling the question for the federal center.",
      },
    ],
    events: [
      {
        id: "yu_development_fund",
        title: "Who Pays for the South?",
        description:
          "Northern republics object to how much they pay into the federal development fund.",
        choices: [
          {
            label: "Keep the fund as it is",
            toward: "left",
            effects: { approval: -0.01, investorConfidence: 0.01 },
          },
          {
            label: "Let republics keep more",
            toward: "right",
            effects: { approval: 0.01, investorConfidence: -0.01 },
          },
        ],
      },
      {
        id: "yu_railway_route",
        title: "One Railway, Two Routes",
        description: "Two republics each want the new main line to run through their own towns.",
        choices: [
          {
            label: "Decide it in Belgrade",
            toward: "left",
            effects: { approval: -0.01, investorConfidence: 0.01 },
          },
          {
            label: "Let the republics agree",
            toward: "right",
            effects: { approval: 0.01, investorConfidence: -0.01 },
          },
        ],
      },
    ],
    basis:
      "Workers' councils date from the 1950 self-management law, and the 1953 constitutional law built on it; later constitutions passed more powers to the republics.",
  },
};

export function openingQuestion(def: NationalQuestionDef): QuestionState {
  return { position: def.opening, turnsAtEnd: 0, crisis: null, quietUntilTurn: 0 };
}

/** What the question's position does now, before traits. */
export function questionEffects(def: NationalQuestionDef, position: number): NationalEffects {
  const side = questionSide(position);
  const strength = ZONE_STRENGTH[questionZone(position)];
  if (!side || strength === 0) return {};
  return Object.fromEntries(
    Object.entries(def[side].effects).map(([key, value]) => [key, value * strength])
  );
}

/** Traits after a crisis is settled. The other side's settlement is undone. */
export function traitsAfterSettlement(
  def: NationalQuestionDef,
  held: readonly string[],
  side: QuestionSide
): string[] {
  const undone = def[side === "left" ? "right" : "left"].settlesInto;
  return [...new Set([...held.filter((id) => id !== undone), def[side].settlesInto])];
}
