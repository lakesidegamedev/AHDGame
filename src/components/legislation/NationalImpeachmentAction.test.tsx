/** @vitest-environment happy-dom */
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
import { NationalImpeachmentAction } from "./NationalImpeachmentAction";

const data = vi.hoisted(() => ({
  president: "000000000000000000000001",
  vp: "000000000000000000000002",
  member: "000000000000000000000003",
  secretary: "000000000000000000000004",
  viewer: "000000000000000000000005",
  npp: "000000000000000000000006",
  nppMember: "000000000000000000000007",
}));
vi.mock("@/lib/auth", () => ({
  getAuthUserWithCharacter: async () => ({ character: { _id: new ObjectId(data.viewer) } }),
}));
vi.mock("@/lib/mongodb", () => ({ getDb: async () => ({}) }));
vi.mock("@/lib/db/repositories/electedOfficials", () => ({
  electedOfficialsCollection: () => ({
    findOne: async (filter: { officeType: string }) => ({
      characterId: new ObjectId(filter.officeType === "president" ? data.president : data.vp),
    }),
  }),
}));
vi.mock("@/lib/db/repositories/cabinetMembers", () => ({
  cabinetMembersCollection: () => ({
    find: (filter: Record<string, unknown>) => ({
      toArray: async () => {
        expect(filter).toMatchObject({
          countryId: "US",
          acting: { $ne: true },
        });
        return [
          {
            _id: new ObjectId(data.member),
            positionId: "secretary_of_state",
            characterId: new ObjectId(data.secretary),
          },
          {
            _id: new ObjectId(data.nppMember),
            positionId: "secretary_of_energy",
            characterId: null,
            isNPP: true,
            nppId: new ObjectId(data.npp),
            characterName: "NPP Secretary",
            confirmedAt: new Date("2026-01-01T00:00:00Z"),
          },
        ];
      },
    }),
  }),
}));
vi.mock("@/lib/db/repositories/cabinetNominations", () => ({
  cabinetNominationsCollection: () => ({
    find: () => ({
      toArray: async () => [
        {
          nomineeNppId: new ObjectId(data.npp),
          positionId: "secretary_of_energy",
          confirmedAt: new Date("2026-01-01T00:00:00Z"),
        },
      ],
    }),
  }),
}));
vi.mock("@/lib/db/repositories/characters", () => ({
  charactersCollection: () => ({
    find: () => ({
      toArray: async () =>
        [data.president, data.vp, data.secretary].map((id) => ({
          _id: new ObjectId(id),
          name: id,
        })),
    }),
  }),
}));
vi.mock("@/app/whitehouse/ImpeachmentPanel", () => ({
  default: (props: {
    office?: string;
    targetCharacterId?: string;
    targetNppId?: string;
    targetCabinetMemberId?: string;
  }) => (
    <div data-testid="target">
      {[
        props.office ?? "president",
        props.targetCharacterId ?? props.targetNppId,
        props.targetCabinetMemberId,
      ]
        .filter(Boolean)
        .join(":")}
    </div>
  ),
}));

describe("national impeachment targets", () => {
  it("shows the incumbent president, vice president and exact confirmed cabinet appointment", async () => {
    render(await NationalImpeachmentAction({ countryId: "US" }));
    const targets = screen.getAllByTestId("target").map((node) => node.textContent);
    expect(targets).toEqual([
      `president:${data.president}`,
      `vicePresident:${data.vp}`,
      `cabinet:${data.secretary}:${data.member}`,
      `cabinet:${data.npp}:${data.nppMember}`,
    ]);
  });
});
