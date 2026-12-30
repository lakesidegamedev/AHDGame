import { describe, expect, it } from "vitest";
import { ObjectId } from "mongodb";
import type { CrisisInteraction } from "@/lib/db/types/crisis";
import { filterOpenCrisisInteractionsForCountry, type BriefCrisisContext } from "./brief";

function makeInteraction(overrides: Partial<CrisisInteraction> = {}): CrisisInteraction {
  return {
    _id: new ObjectId(),
    crisisId: new ObjectId(),
    decisionTree: [
      {
        nodeId: "root",
        type: "choice",
        title: "Test Crisis",
        description: "Respond",
        requiredRoles: ["headOfState"],
        timeLimitMinutes: 1440,
        options: [
          {
            optionId: "default_opt",
            label: "Default option",
            description: "",
            effects: [],
            nextNodeId: null,
          },
        ],
        optionsByRole: {
          belligerent: [
            {
              optionId: "press_claim",
              label: "Press the claim",
              description: "",
              effects: [],
              nextNodeId: null,
            },
          ],
          strategic_partner: [
            {
              optionId: "ru_back",
              label: "Back claimant",
              description: "",
              effects: [],
              nextNodeId: null,
            },
          ],
        },
      },
    ],
    currentNodeId: "root",
    collectiveTarget: null,
    collectiveCurrent: 0,
    contributors: [],
    leaderResponses: [],
    decisionDeadline: null,
    autoResolveOnExpiry: false,
    resolvedAt: null,
    resolutionPath: [],
    resolutionOutcome: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

describe("filterOpenCrisisInteractionsForCountry", () => {
  it("scopes global-response interactions to countries with a role and exposes role-specific options", () => {
    const crisisId = new ObjectId();
    const interaction = makeInteraction({ crisisId });
    const crises = new Map<string, BriefCrisisContext>([
      [
        crisisId.toString(),
        {
          _id: crisisId,
          name: "Pacific Strait Crisis",
          countryIds: ["CN", "US", "RU"],
          globalResponse: {
            conflictKey: "pacific_strait",
            eventKey: "posturing_response",
            roleByCountry: { CN: "belligerent", RU: "strategic_partner" },
            defaultOptionIdByRole: {},
            outcomes: [],
            defaultOutcomeId: "drift",
          },
        },
      ],
    ]);

    const ruResult = filterOpenCrisisInteractionsForCountry([interaction], crises, "RU");
    expect(ruResult).toHaveLength(1);
    expect(ruResult[0]).toMatchObject({
      crisisName: "Pacific Strait Crisis",
      role: "strategic_partner",
      options: [{ optionId: "ru_back", label: "Back claimant" }],
    });

    const deResult = filterOpenCrisisInteractionsForCountry([interaction], crises, "DE");
    expect(deResult).toEqual([]);
  });

  it("omits interactions the country has already answered", () => {
    const crisisId = new ObjectId();
    const interaction = makeInteraction({
      crisisId,
      leaderResponses: [
        {
          countryId: "RU",
          characterId: new ObjectId(),
          characterName: "Moscow Head",
          nodeId: "root",
          optionId: "ru_back",
          optionLabel: "Back claimant",
          respondedAt: new Date(),
        },
      ],
    });
    const crises = new Map<string, BriefCrisisContext>([
      [
        crisisId.toString(),
        {
          _id: crisisId,
          name: "Pacific Strait Crisis",
          countryIds: ["CN", "US", "RU"],
          globalResponse: {
            conflictKey: "pacific_strait",
            eventKey: "posturing_response",
            roleByCountry: { RU: "strategic_partner" },
            defaultOptionIdByRole: {},
            outcomes: [],
            defaultOutcomeId: "drift",
          },
        },
      ],
    ]);

    expect(filterOpenCrisisInteractionsForCountry([interaction], crises, "RU")).toEqual([]);
  });

  it("falls back to requiredCountryIds and crisis.countryIds when no role map exists", () => {
    const crisisId = new ObjectId();
    const interaction = makeInteraction({ crisisId });
    interaction.decisionTree[0].optionsByRole = undefined;
    interaction.decisionTree[0].requiredCountryIds = ["BR"];

    const crises = new Map<string, BriefCrisisContext>([
      [
        crisisId.toString(),
        {
          _id: crisisId,
          name: "Bilateral Dispute",
          countryIds: ["BR", "US"],
        },
      ],
    ]);

    expect(filterOpenCrisisInteractionsForCountry([interaction], crises, "BR")).toHaveLength(1);
    expect(filterOpenCrisisInteractionsForCountry([interaction], crises, "US")).toEqual([]);
  });
});
