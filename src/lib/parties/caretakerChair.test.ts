import { describe, expect, it } from "vitest";
import { ObjectId } from "mongodb";
import type { CommitteeProposal } from "@/lib/db/types/committeeProposal";
import type { PoliticalParty } from "@/lib/db/types/party";
import { getProposalVoterSet } from "@/lib/parties/proposals";
import {
  CARETAKER_COALITION_COOLDOWN_TURNS,
  CARETAKER_COALITION_WINDOW_TURNS,
  caretakerChairNppId,
  caretakerCoalitionCooldownElapsed,
  caretakerCoalitionWindowOpen,
  chooseCaretakerInviteResponse,
  chooseCaretakerPriorityVote,
  chooseCaretakerProposalVote,
  isCaretakerChairActive,
  pickCaretakerCoalitionPartner,
  preferredPolicyThemeKey,
} from "./caretakerChair";

const caretakerId = new ObjectId();

function party(overrides: Partial<PoliticalParty> = {}): PoliticalParty {
  return {
    _id: new ObjectId(),
    countryId: "US",
    sequentialId: 7,
    name: "Test Party",
    abbreviation: "TP",
    color: "#123456",
    economicPosition: 0,
    socialPosition: 0,
    committeeIds: [],
    chairId: null,
    viceChairId: null,
    treasurerId: null,
    isDefault: false,
    caretakerChair: { nppId: caretakerId, sinceTurn: 100 },
    ...overrides,
  } as PoliticalParty;
}

describe("isCaretakerChairActive", () => {
  it("stands in only while chair and vice-chair are both empty", () => {
    expect(isCaretakerChairActive(party())).toBe(true);
    expect(isCaretakerChairActive(party({ chairId: new ObjectId() }))).toBe(false);
    expect(isCaretakerChairActive(party({ viceChairId: new ObjectId() }))).toBe(false);
    expect(isCaretakerChairActive(party({ caretakerChair: null }))).toBe(false);
    expect(isCaretakerChairActive(party({ isDefunct: true }))).toBe(false);
    expect(caretakerChairNppId(party({ chairId: new ObjectId() }))).toBeNull();
  });

  it("adds the caretaker to the proposal voter set only while active", () => {
    expect(getProposalVoterSet(party()).has(caretakerId.toString())).toBe(true);
    expect(
      getProposalVoterSet(party({ chairId: new ObjectId() })).has(caretakerId.toString())
    ).toBe(false);
  });
});

describe("chooseCaretakerProposalVote", () => {
  const npp = { economic: 2, social: 1 };

  it("supports a rename on a non-default party and leaves default identity alone", () => {
    const rename = { type: "rename" } as CommitteeProposal;
    expect(chooseCaretakerProposalVote({ economic: 0, social: 0 }, rename, npp)).toBe("yes");
    expect(
      chooseCaretakerProposalVote({ economic: 0, social: 0, isDefault: true }, rename, npp)
    ).toBeNull();
  });

  it("supports a position shift only when it moves toward its NPPs", () => {
    const toward = {
      type: "positionShift",
      positionShift: { axis: "economic", direction: 1 },
    } as unknown as CommitteeProposal;
    const away = {
      type: "positionShift",
      positionShift: { axis: "economic", direction: -1 },
    } as unknown as CommitteeProposal;
    expect(chooseCaretakerProposalVote({ economic: 0, social: 0 }, toward, npp)).toBe("yes");
    expect(chooseCaretakerProposalVote({ economic: 0, social: 0 }, away, npp)).toBe("no");
    expect(chooseCaretakerProposalVote({ economic: 3, social: 0 }, toward, npp)).toBe("no");
  });

  it("refuses removals and expulsions and stays out of money and personnel questions", () => {
    expect(
      chooseCaretakerProposalVote(
        { economic: 0, social: 0 },
        { type: "removeOfficeHolder" } as CommitteeProposal,
        npp
      )
    ).toBe("no");
    expect(
      chooseCaretakerProposalVote(
        { economic: 0, social: 0 },
        { type: "expelMember" } as CommitteeProposal,
        npp
      )
    ).toBe("no");
    for (const type of [
      "fundsTransactionVote",
      "transactionApprovalMode",
      "fundsApprovalPolicy",
      "electionMethod",
      "electionDuration",
      "campaignerAppointment",
      "interimChairAppointment",
      "unbanMember",
    ]) {
      expect(
        chooseCaretakerProposalVote({ economic: 0, social: 0 }, { type } as CommitteeProposal, npp)
      ).toBeNull();
    }
  });

  it("merges only with a close, non-default, human-chaired, non-renewal party", () => {
    const merge = {
      type: "merge",
      merge: { targetPartyId: new ObjectId() },
    } as unknown as CommitteeProposal;
    const aligned = { economic: 1, social: 1, isDefault: false, chairId: new ObjectId() };
    expect(
      chooseCaretakerProposalVote({ economic: 0, social: 0 }, merge, npp, { targetParty: aligned })
    ).toBe("yes");
    expect(
      chooseCaretakerProposalVote({ economic: 0, social: -3 }, merge, npp, {
        targetParty: aligned,
      })
    ).toBe("no");
    expect(
      chooseCaretakerProposalVote({ economic: 0, social: 0 }, merge, npp, {
        targetParty: { ...aligned, chairId: null },
      })
    ).toBe("no");
    expect(
      chooseCaretakerProposalVote({ economic: 0, social: 0 }, merge, npp, {
        targetParty: { ...aligned, isDefault: true },
      })
    ).toBeNull();
    expect(
      chooseCaretakerProposalVote({ economic: 0, social: 0 }, merge, npp, {
        targetParty: { ...aligned, renewalOrigin: { cycle: 3 } as PoliticalParty["renewalOrigin"] },
      })
    ).toBeNull();
    expect(
      chooseCaretakerProposalVote({ economic: 0, social: 0, isDefault: true }, merge, npp, {
        targetParty: aligned,
      })
    ).toBeNull();
  });
});

describe("coalition alignment rules", () => {
  it("accepts aligned invitations and declines distant ones", () => {
    expect(
      chooseCaretakerInviteResponse({ economic: 1, social: 1 }, { economic: 2, social: -1 })
    ).toBe("accept");
    expect(
      chooseCaretakerInviteResponse({ economic: 1, social: 1 }, { economic: 4, social: 1 })
    ).toBe("decline");
  });

  it("picks the closest aligned partner with a human chair", () => {
    const partyPos = { economic: 0, social: 0 };
    const picked = pickCaretakerCoalitionPartner(partyPos, [
      { chairId: new ObjectId(), economic: 1, social: 2 },
      { chairId: new ObjectId(), economic: 1, social: 0 },
      { chairId: null, viceChairId: null, economic: 0, social: 0 },
    ]);
    expect(picked).not.toBeNull();
    expect(picked?.economic).toBe(1);
    expect(picked?.social).toBe(0);
    expect(
      pickCaretakerCoalitionPartner(partyPos, [
        { chairId: null, viceChairId: null, economic: 0, social: 0 },
      ])
    ).toBeNull();
  });

  it("votes coalition priorities by platform direction", () => {
    const leftParty = { economic: -3, social: 0 };
    expect(
      chooseCaretakerPriorityVote(leftParty, {
        type: "policy_theme",
        policyThemeKey: "labor_rights",
        stance: "support",
      })
    ).toBe("support");
    expect(
      chooseCaretakerPriorityVote(leftParty, {
        type: "policy_theme",
        policyThemeKey: "tax_relief",
        stance: "support",
      })
    ).toBe("oppose");
    expect(
      chooseCaretakerPriorityVote(leftParty, {
        type: "policy_theme",
        policyThemeKey: "immigration",
        stance: "support",
      })
    ).toBe("abstain");
    expect(
      chooseCaretakerPriorityVote(leftParty, {
        type: "bill",
        policyThemeKey: null,
        stance: "support",
      })
    ).toBe("support");
  });

  it("picks the strongest aligned theme for a starter priority", () => {
    expect(preferredPolicyThemeKey({ economic: 4, social: 1 })).toBe("economic_growth");
    expect(preferredPolicyThemeKey({ economic: -2, social: 0 })).toBe("labor_rights");
    expect(preferredPolicyThemeKey({ economic: 0, social: 0 })).toBe("anti_corruption");
  });

  it("opens the coalition window only just after an election and enforces cooldown", () => {
    expect(caretakerCoalitionWindowOpen(100, 100)).toBe(true);
    expect(caretakerCoalitionWindowOpen(100, 100 + CARETAKER_COALITION_WINDOW_TURNS)).toBe(true);
    expect(caretakerCoalitionWindowOpen(100, 101 + CARETAKER_COALITION_WINDOW_TURNS)).toBe(false);
    expect(caretakerCoalitionWindowOpen(null, 100)).toBe(false);

    expect(caretakerCoalitionCooldownElapsed(null, 100)).toBe(true);
    expect(caretakerCoalitionCooldownElapsed(200, 200 + CARETAKER_COALITION_COOLDOWN_TURNS)).toBe(
      true
    );
    expect(
      caretakerCoalitionCooldownElapsed(200, 200 + CARETAKER_COALITION_COOLDOWN_TURNS - 1)
    ).toBe(false);
  });
});
