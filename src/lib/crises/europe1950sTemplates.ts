/**
 * National crises of Europe between 1953 and 1959. Each can strike any country
 * it fits, at any time in the window, so none of them replays a known date.
 */
import type { CrisisTemplate } from "@/lib/db/types/crisis";
import { WARSAW_PACT_SATELLITE_COUNTRY_IDS } from "@/lib/crises/warsawPactSatellites";
import { crisisImageUrl } from "@/lib/crises/crisisImages";
import {
  approvalDrag,
  approvalOnce,
  metricDrag,
  metricOnce,
  singleDecisionCrisis,
} from "@/lib/crises/singleDecisionCrisis";

const WINDOW = { fromYear: 1953, untilYear: 1959 } as const;
const image = (name: string) => crisisImageUrl({ name, kind: "political" }, 1600);
const rarely = (spawnChance: number) =>
  ({ kind: "random", cooldownTurns: 192, scope: "country", spawnChance }) as const;

const WORKERS_UPRISING = singleDecisionCrisis({
  ...WINDOW,
  name: "Workers' Uprising",
  heroImage: image("Mass protest"),
  geo: { countries: WARSAW_PACT_SATELLITE_COUNTRY_IDS },
  autoTrigger: rarely(0.0025),
  description:
    "Building workers in {location} have downed tools over higher work quotas, and the strike has become a march on the ministries. Some of the crowd want lower quotas and others want free elections.",
  durationTurns: 24,
  effects: [
    approvalDrag(-0.004, "Crowds in the streets"),
    metricDrag("consumerConfidence", -0.004, "Factories and shops shut"),
  ],
  wireStart: "Strikes over work quotas in {location} have turned into marches on the ministries.",
  wireEnd: "The strikes are over and the factories are running again.",
  question: "The security ministry is asking for orders. What do you do?",
  options: [
    {
      optionId: "crush",
      label: "Send in the troops",
      description:
        "Clear the streets by force. Order returns quickly and support falls. The news may bring workers out elsewhere in the bloc.",
      durationReductionTurns: 12,
      effects: [
        approvalOnce(-0.06, "Blood on the streets"),
        metricOnce("consumerConfidence", -0.03, "Fear and shortages"),
      ],
      action: {
        kind: "spawnFollowUpCrisis",
        templateKey: "workers_uprising",
        countryPool: "warsawPactSatellites",
        excludeCurrentCountry: true,
        chance: 0.35,
      },
    },
    {
      optionId: "quotas",
      label: "Withdraw the quotas",
      description:
        "Cancel the new quotas and cut food prices. Most workers go home, and the plan falls behind.",
      durationReductionTurns: 6,
      effects: [
        approvalOnce(0.03, "Quotas withdrawn"),
        metricOnce("exports", -0.03, "Output below plan"),
      ],
    },
    {
      optionId: "wait",
      label: "Wait it out",
      description: "Keep the troops in barracks and concede nothing. The strike runs its course.",
      effects: [approvalOnce(-0.02, "The government is seen to dither")],
    },
  ],
});

const FLIGHT_WEST = singleDecisionCrisis({
  ...WINDOW,
  name: "Flight to the West",
  heroImage: image("Refugee columns"),
  geo: { countries: ["DD", "HU", "CS"] },
  autoTrigger: rarely(0.002),
  description:
    "Doctors, engineers and farmers are leaving {location} for the West in growing numbers. Clinics are short of staff and fields are going unsown.",
  durationTurns: 24,
  effects: [metricDrag("consumerConfidence", -0.004, "Skilled workers are leaving")],
  wireStart:
    "Skilled workers are leaving {location} for the West faster than they can be replaced.",
  wireEnd: "The rush to the border has slowed.",
  question: "How do you keep people from leaving?",
  options: [
    {
      optionId: "close_border",
      label: "Close the border",
      description: "Guard every crossing. The departures stop and so does a good deal of trade.",
      durationReductionTurns: 12,
      effects: [
        approvalOnce(-0.05, "Families cut off"),
        metricOnce("exports", -0.03, "Border trade halted"),
      ],
    },
    {
      optionId: "raise_pay",
      label: "Raise pay for skilled work",
      description:
        "Pay doctors and engineers more to stay. It works slowly, and money for industry runs short.",
      durationReductionTurns: 6,
      effects: [
        approvalOnce(0.02, "Better pay for skilled work"),
        metricOnce("investorConfidence", -0.02, "Less money for industry"),
      ],
    },
    {
      optionId: "denounce",
      label: "Denounce the leavers",
      description: "Call them traitors in the press and change nothing.",
      effects: [approvalOnce(-0.01, "Nobody is persuaded")],
    },
  ],
});

const COLONIAL_WAR = singleDecisionCrisis({
  ...WINDOW,
  name: "Independence War Overseas",
  heroImage: image("Colonial war"),
  geo: { countries: ["FR", "UK"] },
  autoTrigger: rarely(0.0025),
  description:
    "An independence movement in one of the overseas territories of {location} has taken up arms. The garrison wants reinforcements, and conscripts' families want them home.",
  durationTurns: 36,
  effects: [
    approvalDrag(-0.004, "A war far from home"),
    metricDrag("investorConfidence", -0.004, "The cost of the war"),
  ],
  wireStart: "An independence movement overseas has taken up arms against {location}.",
  wireEnd: "The fighting overseas has died down.",
  question: "Do you fight, talk or leave?",
  options: [
    {
      optionId: "reinforce",
      label: "Send reinforcements",
      description: "Send conscripts and win back the countryside. Popular now, and expensive.",
      effects: [
        approvalOnce(0.03, "The country rallies"),
        metricOnce("investorConfidence", -0.05, "War spending"),
      ],
    },
    {
      optionId: "negotiate",
      label: "Offer self-government",
      description:
        "Open talks on self-government. The fighting ends sooner, and settlers feel betrayed.",
      durationReductionTurns: 18,
      effects: [approvalOnce(-0.03, "Settlers and veterans are furious")],
    },
    {
      optionId: "withdraw",
      label: "Grant independence",
      description: "Set a date and bring the troops home. The war ends at once, and so does trade.",
      durationReductionTurns: 30,
      effects: [
        approvalOnce(-0.05, "A humiliation in parliament"),
        metricOnce("exports", -0.03, "Overseas markets lost"),
        metricOnce("investorConfidence", 0.02, "No more war spending"),
      ],
    },
  ],
});

const REARMAMENT_PROTESTS = singleDecisionCrisis({
  ...WINDOW,
  name: "Protests Against Rearmament",
  heroImage: image("Mass protest"),
  geo: { countries: ["DE", "IT", "FR", "UK"] },
  autoTrigger: rarely(0.002),
  description:
    "Churches, unions and veterans in {location} are marching against new weapons and longer conscription. They say one war in a lifetime was enough.",
  durationTurns: 24,
  effects: [approvalDrag(-0.004, "Marches against rearmament")],
  wireStart: "Marches against rearmament are filling town squares across {location}.",
  wireEnd: "The marches against rearmament have thinned out.",
  question: "How do you answer the marchers?",
  options: [
    {
      optionId: "stand_firm",
      label: "Defend the programme",
      description: "Argue that a strong army keeps the peace. Allies approve, marchers do not.",
      effects: [
        approvalOnce(-0.03, "The marchers are ignored"),
        metricOnce("investorConfidence", 0.02, "Arms orders are safe"),
      ],
    },
    {
      optionId: "shorten_service",
      label: "Shorten conscription",
      description: "Keep the weapons and send conscripts home earlier. Many marchers go home too.",
      durationReductionTurns: 12,
      effects: [
        approvalOnce(0.02, "Sons home sooner"),
        metricOnce("unemployment", 0.005, "Conscripts looking for work"),
      ],
    },
    {
      optionId: "say_nothing",
      label: "Say nothing",
      description: "Let the marches tire themselves out.",
      effects: [approvalOnce(-0.01, "The government looks distant")],
    },
  ],
});

const COAL_GLUT = singleDecisionCrisis({
  ...WINDOW,
  name: "Coal Glut",
  heroImage: image("Miners strike"),
  geo: { countries: ["DE", "FR", "UK"] },
  autoTrigger: rarely(0.002),
  description:
    "Cheap oil and imported coal have left mountains of unsold coal at the pits of {location}. The oldest mines lose money on every tonne, and whole towns depend on them.",
  durationTurns: 24,
  effects: [metricDrag("consumerConfidence", -0.004, "Short weeks at the pits")],
  wireStart: "Unsold coal is piling up at the pits of {location} and miners are on short weeks.",
  wireEnd: "The coal heaps are shrinking and the pits have settled down.",
  question: "What happens to the old pits?",
  options: [
    {
      optionId: "close_pits",
      label: "Close the worst pits",
      description:
        "Shut the mines that lose money. Industry gets cheaper fuel, miners lose their jobs.",
      durationReductionTurns: 12,
      effects: [
        approvalOnce(-0.04, "Pit towns abandoned"),
        metricOnce("unemployment", 0.01, "Miners laid off"),
        metricOnce("investorConfidence", 0.04, "Cheaper fuel for industry"),
      ],
    },
    {
      optionId: "keep_open",
      label: "Keep every pit open",
      description:
        "Pay the losses and burn local coal. The towns are grateful and fuel stays dear.",
      durationReductionTurns: 6,
      effects: [
        approvalOnce(0.03, "Pit towns saved"),
        metricOnce("investorConfidence", -0.04, "Dear fuel for industry"),
      ],
    },
    {
      optionId: "leave_it",
      label: "Leave it to the companies",
      description: "Let the owners decide which pits survive.",
      effects: [approvalOnce(-0.01, "Miners feel forgotten")],
    },
  ],
});

const DOLLAR_SHORTAGE = singleDecisionCrisis({
  ...WINDOW,
  name: "Dollar Shortage",
  heroImage: image("Trade war at the ports"),
  geo: { countries: ["UK", "FR", "IT", "GR", "TR", "ES", "YU", "AT", "FI"] },
  autoTrigger: rarely(0.002),
  description:
    "{location} is running out of dollars to pay for American grain, oil and machines. The central bank says the reserves will last a few weeks.",
  durationTurns: 24,
  effects: [metricDrag("investorConfidence", -0.004, "Reserves are draining")],
  wireStart: "{location} is short of dollars and importers are being told to wait.",
  wireEnd: "The dollar reserves of {location} have steadied.",
  question: "How do you make the dollars last?",
  options: [
    {
      optionId: "ration",
      label: "Ration imports",
      description: "License every foreign purchase. Dollars last longer and shops look emptier.",
      durationReductionTurns: 12,
      effects: [
        approvalOnce(-0.03, "Rationing again"),
        metricOnce("consumerConfidence", -0.03, "Empty shelves"),
        metricOnce("exports", 0.04, "Fewer imports"),
      ],
    },
    {
      optionId: "export_drive",
      label: "Send goods abroad first",
      description: "Tell factories to export before they supply shops at home.",
      durationReductionTurns: 6,
      effects: [
        metricOnce("exports", 0.03, "Exports come first"),
        metricOnce("consumerConfidence", -0.02, "Cars and cloth go abroad"),
      ],
    },
    {
      optionId: "hold_on",
      label: "Hold on",
      description: "Change nothing and hope the trade figures turn.",
      effects: [metricOnce("investorConfidence", -0.03, "No plan for the reserves")],
    },
  ],
});

export const EUROPE_1950S_CRISIS_TEMPLATES: Record<string, CrisisTemplate> = {
  workers_uprising: WORKERS_UPRISING,
  flight_to_the_west: FLIGHT_WEST,
  colonial_independence_war: COLONIAL_WAR,
  rearmament_protests: REARMAMENT_PROTESTS,
  coal_glut: COAL_GLUT,
  dollar_shortage: DOLLAR_SHORTAGE,
};
