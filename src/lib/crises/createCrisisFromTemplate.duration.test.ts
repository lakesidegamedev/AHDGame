import { describe, expect, it } from "vitest";
import { ObjectId, type Db } from "mongodb";
import { createMockDb } from "@/lib/test-utils/mockDb";
import type { CrisisTemplate } from "@/lib/db/types/crisis";
import { createCrisisFromTemplate } from "./createCrisisFromTemplate";

const template: CrisisTemplate = {
  name: "Pandemic response",
  description: "Choose a response",
  scope: "country",
  countryIds: ["US"],
  regionIds: [],
  durationTurns: 12,
  effects: [],
  wireMessageOnStart: "Response opens",
  wireMessageOnEnd: "Response ends",
};
describe("authored vs interactive crisis duration", () => {
  it.each([true, false])(
    "floors interactive shared responses to 24 turns while keeping non-interactive authored durations (shared: %s)",
    async (shared) => {
      const db = createMockDb();
      await createCrisisFromTemplate(db as unknown as Db, {
        template,
        scope: "country",
        countryIds: ["US"],
        regionIds: [],
        currentTurn: 48,
        ...(shared
          ? {
              globalResponse: {
                conflictKey: "pandemic",
                eventKey: "response",
                roleByCountry: { US: "belligerent" as const },
                defaultOptionIdByRole: {},
                outcomes: [],
                defaultOutcomeId: "none",
              },
            }
          : {}),
      });
      const inserted = db.collectionMocks.crises.insertOne.mock.calls[0][0];
      expect(inserted.durationTurns).toBe(shared ? 24 : 12);
    }
  );
});

it("creates the first interaction and its deadline after inserting the crisis", async () => {
  const db = createMockDb();
  const crisisId = new ObjectId();
  const insertCrisis = db.collection("crises").insertOne;
  const insertInteraction = db.collection("crisisInteractions").insertOne;
  insertCrisis.mockResolvedValueOnce({ insertedId: crisisId });

  const result = await createCrisisFromTemplate(db as unknown as Db, {
    template: {
      ...template,
      interactionDefinition: {
        autoResolveOnExpiry: true,
        decisionTree: [
          {
            nodeId: "response",
            type: "choice",
            title: "Respond",
            description: "Choose a response",
            requiredRoles: ["headOfState"],
            timeLimitMinutes: 45,
            options: [],
          },
        ],
      },
    },
    scope: "country",
    countryIds: ["US"],
    regionIds: [],
    currentTurn: 48,
  });

  expect(result).toBe(crisisId);
  expect(insertCrisis).toHaveBeenCalledBefore(insertInteraction);
  expect(insertInteraction).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ crisisId, currentNodeId: "response", autoResolveOnExpiry: true })
  );
  const interaction = insertInteraction.mock.calls[0][0];
  expect(interaction.decisionDeadline.getTime() - interaction.createdAt.getTime()).toBe(
    45 * 60_000
  );
});
