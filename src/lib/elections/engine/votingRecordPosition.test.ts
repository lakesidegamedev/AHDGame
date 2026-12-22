import { describe, expect, it } from "vitest";
import { ObjectId } from "mongodb";
import type { ElectionCandidate } from "@/lib/db/types/election";
import {
  applyVotingRecordPositions,
  computeRevealedPositionFromBills,
} from "./votingRecordPosition";

describe("votingRecordPosition", () => {
  it("leaves slider position untouched when candidate has too few substantive votes", () => {
    const out = computeRevealedPositionFromBills({
      sliderEP: 0,
      sliderSP: 0,
      records: [{ vote: "for", economic: -4, social: -3 }],
    });
    expect(out).toEqual({ charEP: 0, charSP: 0 });
  });

  it("pulls a faux-moderate toward their actual roll-call votes up to 45% weight", () => {
    const records = Array.from({ length: 8 }, () => ({
      vote: "for" as const,
      economic: -4,
      social: -3,
    }));
    const out = computeRevealedPositionFromBills({
      sliderEP: 0.2,
      sliderSP: 0.1,
      records,
    });
    expect(out.charEP).toBeLessThan(-1.5);
    expect(out.charSP).toBeLessThan(-1.1);
  });

  it("counts nay votes against extreme bills in the opposite direction", () => {
    const records = [
      { vote: "against" as const, economic: 4, social: 4 },
      { vote: "against" as const, economic: 4, social: 4 },
      { vote: "against" as const, economic: 4, social: 4 },
    ];
    const out = computeRevealedPositionFromBills({
      sliderEP: 1,
      sliderSP: 1,
      records,
    });
    expect(out.charEP).toBeLessThan(1);
    expect(out.charSP).toBeLessThan(1);
  });

  it("applies merged national and state records using both characterId and npp_ keys", () => {
    const cId = new ObjectId();
    const nppCandId = new ObjectId();
    const nppId = new ObjectId();
    const charId = new ObjectId();
    const electionId = new ObjectId();

    const candidates = [
      {
        _id: cId,
        electionId,
        characterId: charId,
        characterName: "Player",
        party: "1",
        status: "active",
        isNPP: false,
      } as ElectionCandidate,
      {
        _id: nppCandId,
        electionId,
        characterId: new ObjectId(),
        nppId,
        characterName: "NPP",
        party: "2",
        status: "active",
        isNPP: true,
      } as ElectionCandidate,
    ];

    const out = applyVotingRecordPositions({
      enriched: [
        {
          candidateId: cId.toString(),
          characterId: charId.toString(),
          characterName: "Player",
          party: "1",
          isNPP: false,
          charEP: 0,
          charSP: 0,
          favorability: 50,
          politicalInfluence: 50,
          nationalInfluence: 50,
          infamy: 0,
        },
        {
          candidateId: nppCandId.toString(),
          characterId: nppCandId.toString(),
          characterName: "NPP",
          party: "2",
          isNPP: true,
          charEP: 0,
          charSP: 0,
          favorability: 50,
          politicalInfluence: 50,
          nationalInfluence: 50,
          infamy: 0,
        },
      ],
      candidates,
      nationalRecords: new Map([[charId.toString(), [{ vote: "for", economic: 4, social: 4 }]]]),
      stateRecords: new Map([
        [charId.toString(), [{ vote: "for", economic: 4, social: 4 }]],
        [
          `npp_${nppId.toString()}`,
          [
            { vote: "for", economic: -4, social: -4 },
            { vote: "for", economic: -4, social: -4 },
          ],
        ],
      ]),
    });

    expect(out[0].charEP).toBeGreaterThan(0.5);
    expect(out[1].charEP).toBeLessThan(-0.5);
  });
});
