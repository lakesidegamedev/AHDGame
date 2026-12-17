import { ObjectId, type Db } from "mongodb";
import { describe, expect, it } from "vitest";
import type { GovernmentFormation } from "@/lib/db/types/governmentFormation";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import {
  currentPrimeMinisterMandate,
  primeMinisterSuccessionLegislationTypes,
  primeMinisterSuccessionUpdate,
} from "./primeMinisterSuccessionLaw";

const outgoing = new ObjectId();
const replacement = new ObjectId();

function formation(values: Partial<GovernmentFormation> = {}): GovernmentFormation {
  const now = new Date();
  return {
    _id: "UK",
    countryId: "UK",
    cycle: 3,
    status: "formed",
    formationType: "majority",
    lostMajority: false,
    pmCharacterId: outgoing,
    pmName: "Outgoing prime minister",
    governingPartyId: "1",
    coalitionId: null,
    coalitionPartyIds: null,
    totalSeatsSupporting: 100,
    majorityThreshold: 80,
    seatsByParty: { "1": 100 },
    totalSeats: 150,
    activeVoteId: null,
    formedAt: now,
    formedTurn: 10,
    collapsedAt: null,
    createdAt: now,
    updatedAt: now,
    ...values,
  };
}

describe("prime minister succession election law", () => {
  it.each(["UK", "JP"] as const)(
    "requires an election after a mid-term change in %s",
    async (countryId) => {
      const world = createInMemoryDb();
      const catalog = primeMinisterSuccessionLegislationTypes.find(
        (row) => row.countryScope === countryId.toLowerCase()
      );
      world.seed("enactedLaws", [
        {
          _id: new ObjectId(),
          legislationTypeId: catalog?._id,
          countryId,
          scope: "national",
          policyOptionIndex: 1,
          enactedAt: new Date(),
        },
      ]);
      const outgoingGovernment = formation({ countryId });
      const government = formation({
        countryId,
        status: "pending",
        pmCharacterId: null,
        primeMinisterMandate: currentPrimeMinisterMandate(countryId, outgoingGovernment),
      });

      await expect(
        primeMinisterSuccessionUpdate(world as unknown as Db, countryId, government, replacement)
      ).resolves.toMatchObject({ pmSuccessionElectionRequired: true });

      for (const [currentGovernment, candidate] of [
        [government, outgoing],
        [formation({ ...government, cycle: 4 }), replacement],
      ] as const) {
        await expect(
          primeMinisterSuccessionUpdate(
            world as unknown as Db,
            countryId,
            currentGovernment,
            candidate
          )
        ).resolves.not.toHaveProperty("pmSuccessionElectionRequired");
      }
      await expect(
        primeMinisterSuccessionUpdate(
          world as unknown as Db,
          countryId,
          government,
          replacement,
          null,
          true
        )
      ).resolves.not.toHaveProperty("pmSuccessionElectionRequired");
    }
  );

  it("uses the current law and preserves ordinary formation if it is repealed or changed", async () => {
    const world = createInMemoryDb();
    const typeId = primeMinisterSuccessionLegislationTypes[0]._id;
    world.seed("enactedLaws", [
      {
        _id: new ObjectId(),
        countryId: "UK",
        scope: "national",
        legislationTypeId: typeId,
        policyOptionIndex: 1,
        enactedAt: new Date("2026-01-01"),
        repealedAt: new Date("2026-02-01"),
      },
      {
        _id: new ObjectId(),
        countryId: "UK",
        scope: "national",
        legislationTypeId: typeId,
        policyOptionIndex: 0,
        enactedAt: new Date("2026-02-01"),
      },
    ]);
    await expect(
      primeMinisterSuccessionUpdate(world as unknown as Db, "UK", formation(), null, replacement)
    ).resolves.toEqual({
      primeMinisterMandate: { incumbent: `npp:${replacement.toHexString()}`, cycle: 3 },
    });
  });
});
