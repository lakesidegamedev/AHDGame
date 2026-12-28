import { describe, expect, it } from "vitest";
import {
  TREATY_DECISION_TURNS,
  expireTreaties,
  openingLadder1953,
  type IntegrationLadder,
} from "./integrationLadder";
import {
  applyTreatyAction,
  mayTakeTreatyAction,
  selectPartyTreatyAction,
  treatyDecisionLabel,
  treatyOptions,
} from "./treatyDecisions";

const SIX = ["BE", "DE", "FR", "IT", "LU", "NL"];
const FEDERALIST = { economic: 4, social: -5 };
const MODERATE = { economic: 1, social: 0 };
const NATIONALIST = { economic: -2, social: 5 };

function act(ladder: IntegrationLadder, country: string, action: "propose" | "ratify" | "reject") {
  return applyTreatyAction(ladder, "economic_community", country, action, `bill-${country}`, 50);
}

describe("European treaty decisions", () => {
  it("opens in 1953 with only the defence treaty to answer, and only for the six", () => {
    const ladder = openingLadder1953(0);
    expect(treatyOptions(ladder, "FR", 1)).toEqual([
      { treaty: "coal_steel", action: "leave" },
      { treaty: "defence_community", action: "ratify" },
      { treaty: "defence_community", action: "reject" },
    ]);
    expect(treatyOptions(ladder, "UK", 1)).toEqual([]);
  });

  it("lets a member propose once the treaties beneath have settled, and counts it as consent", () => {
    const ladder = openingLadder1953(0);
    expect(mayTakeTreatyAction(ladder, "economic_community", "FR", "propose", 47)).toBe(false);
    expect(mayTakeTreatyAction(ladder, "economic_community", "FR", "propose", 48)).toBe(true);
    const opened = act(ladder, "FR", "propose").economic_community!;
    expect(opened.status).toBe("open");
    expect(opened.parties).toEqual(SIX);
    expect(opened.decisions.FR.approved).toBe(true);
  });

  it("treats a second proposal passed after the treaty opened as consent", () => {
    const opened = act(openingLadder1953(0), "FR", "propose");
    const joined = act(opened, "DE", "propose").economic_community!;
    expect(Object.keys(joined.decisions).sort()).toEqual(["DE", "FR"]);
    expect(joined.openedTurn).toBe(50);
  });

  it("changes nothing for an outsider or a decision that no longer applies", () => {
    const ladder = openingLadder1953(0);
    expect(act(ladder, "UK", "propose")).toBe(ladder);
    expect(act(ladder, "FR", "ratify")).toBe(ladder);
    const left = applyTreatyAction(ladder, "coal_steel", "IT", "leave", "b", 3);
    expect(applyTreatyAction(left, "coal_steel", "IT", "leave", "b", 3)).toBe(left);
  });

  it("reads silence at the deadline as refusal", () => {
    const ladder = openingLadder1953(0);
    expect(expireTreaties(ladder, TREATY_DECISION_TURNS - 1)).toBe(ladder);
    const closed = expireTreaties(ladder, TREATY_DECISION_TURNS);
    expect(closed.defence_community?.status).toBe("failed");
    expect(closed.coal_steel).toEqual(ladder.coal_steel);
    expect(expireTreaties(closed, TREATY_DECISION_TURNS + 1)).toBe(closed);
  });

  it("lets those who answered go ahead when a willing treaty expires", () => {
    const ladder: IntegrationLadder = {
      ...openingLadder1953(0),
      political_community: {
        status: "open",
        openedTurn: 10,
        parties: SIX,
        decisions: Object.fromEntries(
          ["BE", "FR", "NL"].map((id) => [id, { approved: true, decisionId: id, turn: 12 }])
        ),
      },
    };
    const closed = expireTreaties(ladder, 10 + TREATY_DECISION_TURNS).political_community!;
    expect(closed.status).toBe("in_force");
    expect(closed.parties).toEqual(["BE", "FR", "NL"]);
  });

  it("has parties answer by conviction and ask for more only when convinced", () => {
    const pick = (policy: { economic: number; social: number }, ladder: IntegrationLadder) =>
      selectPartyTreatyAction({ ladder, countryId: "FR", policy, turn: 60 });
    const opening = openingLadder1953(0);
    expect(pick(FEDERALIST, opening)).toMatchObject({
      treaty: "defence_community",
      action: "ratify",
    });
    expect(pick(NATIONALIST, opening)).toMatchObject({
      treaty: "defence_community",
      action: "reject",
    });
    const settled = applyTreatyAction(opening, "defence_community", "FR", "reject", "b", 5);
    expect(pick(MODERATE, settled)).toMatchObject({
      treaty: "economic_community",
      action: "propose",
    });
    expect(pick({ economic: 0, social: 4 }, settled)).toBeNull();
    expect(pick({ economic: -5, social: 5 }, settled)).toMatchObject({
      treaty: "coal_steel",
      action: "leave",
    });
    expect(pick({ economic: Number.NaN, social: 0 }, opening)).toBeNull();
  });

  it("names decisions in plain words", () => {
    expect(treatyDecisionLabel({ treaty: "customs_union", action: "propose" })).toBe(
      "Propose the European Customs Union"
    );
  });

  it("carries consent only to the applicant the bill named", () => {
    const asked = applyTreatyAction(openingLadder1953(0), "coal_steel", "UK", "join", "b", 96);
    expect(asked.coal_steel?.application?.countryId).toBe("UK");
    const admit = treatyOptions(asked, "FR", 97).find((option) => option.action === "admit");
    expect(admit).toEqual({ treaty: "coal_steel", action: "admit", applicant: "UK" });
    expect(treatyDecisionLabel(admit!)).toBe(
      "Admit United Kingdom to the Coal and Steel Community"
    );
    const vote = (applicant?: string) =>
      applyTreatyAction(asked, "coal_steel", "FR", "admit", "bill", 98, applicant);
    expect(vote("IE")).toBe(asked);
    expect(vote()).toBe(asked);
    expect(vote("UK").coal_steel?.application?.decisions.FR.approved).toBe(true);
    expect(treatyOptions(asked, "UK", 97)).toEqual([]);
  });

  it("lets committed outsiders apply and members answer by conviction", () => {
    const opening = openingLadder1953(0);
    const choose = (
      ladder: IntegrationLadder,
      countryId: string,
      policy: typeof MODERATE,
      turn: number
    ) => selectPartyTreatyAction({ ladder, countryId, policy, turn });
    expect(choose(opening, "UK", FEDERALIST, 95)).toBeNull();
    expect(choose(opening, "UK", FEDERALIST, 96)).toMatchObject({ action: "join" });
    expect(choose(opening, "UK", NATIONALIST, 96)).toBeNull();
    // With the army question answered, the application is the next question.
    const settled = applyTreatyAction(opening, "defence_community", "FR", "reject", "b", 5);
    const asked = applyTreatyAction(settled, "coal_steel", "UK", "join", "b", 96);
    expect(choose(asked, "FR", FEDERALIST, 97)).toMatchObject({ action: "admit", applicant: "UK" });
    expect(choose(asked, "FR", NATIONALIST, 97)).toMatchObject({ action: "refuse" });
  });
});

describe("eastern decisions", () => {
  const ladder = openingLadder1953(0);
  const choose = (countryId: string, economic: number, social: number, turn = 100) =>
    selectPartyTreatyAction({ ladder, countryId, policy: { economic, social }, turn });

  it("has a planned-economy party deepen the bloc and a market party leave it", () => {
    expect(choose("RU", -4, 2)).toMatchObject({ treaty: "joint_planning", action: "propose" });
    expect(choose("HU", 3, 1)).toMatchObject({ treaty: "mutual_assistance", action: "leave" });
    expect(choose("HU", 0, 0)).toBeNull();
  });

  it("leaves Finland outside both blocs unless its governing party is firmly for one", () => {
    expect(choose("FI", -2, -1)?.treaty).not.toBe("mutual_assistance");
    expect(choose("FI", 0, 1)).toBeNull();
  });
});
