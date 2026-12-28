import { describe, expect, it } from "vitest";
import {
  EUROPEAN_TREATIES,
  EUROPEAN_TREATY_IDS,
  FAILED_TREATY_RETRY_TURNS,
  ACCESSION_SETTLED_TURNS,
  TREATY_DECISION_TURNS,
  decideApplication,
  openApplication,
  expireTreaties,
  poolingSince,
  centralization,
  decideTreaty,
  eligibleSignatories,
  leaveTreaty,
  mayApply,
  openTreaty,
  openingLadder1953,
  pooledPowers,
  treatyRefusal,
  type EuropeanTreatyId,
  type IntegrationLadder,
} from "./integrationLadder";

const SIX = ["BE", "DE", "FR", "IT", "LU", "NL"];

function decideAll(
  ladder: IntegrationLadder,
  id: EuropeanTreatyId,
  turn: number,
  against: string[] = []
): IntegrationLadder {
  return ladder[id]!.parties.reduce(
    (state, country) =>
      decideTreaty(state, id, country, {
        approved: !against.includes(country),
        decisionId: `${id}:${country}:${turn}`,
        turn,
      }),
    ladder
  );
}

/** Pass a treaty at the first turn it can open. */
function pass(ladder: IntegrationLadder, id: EuropeanTreatyId, turn: number, against?: string[]) {
  expect(treatyRefusal(ladder, id, turn)).toBeNull();
  return decideAll(openTreaty(ladder, id, turn), id, turn, against);
}

function customsUnionLadder() {
  let ladder = pass(openingLadder1953(1), "economic_community", 49);
  ladder = pass(ladder, "customs_union", 97);
  return ladder;
}

describe("eastern treaties", () => {
  const start = openingLadder1953(0);

  it("keeps a people's republic out of western treaties until it breaks with Moscow", () => {
    expect(mayApply(start, "coal_steel", "HU", 100)).toBe(false);
    const free = leaveTreaty(start, "mutual_assistance", "HU", 100);
    expect(free.mutual_assistance?.parties).not.toContain("HU");
    expect(mayApply(free, "coal_steel", "HU", 100)).toBe(true);
  });

  it("closes the east to a country bound to the west", () => {
    expect(mayApply(start, "mutual_assistance", "FR", 100)).toBe(false);
    expect(mayApply(start, "mutual_assistance", "FI", 100)).toBe(true);
  });

  it("ends when Moscow leaves, taking the treaties above with it", () => {
    const planned = pass(start, "joint_planning", 48);
    expect(planned.joint_planning?.status).toBe("in_force");
    const ended = leaveTreaty(planned, "mutual_assistance", "RU", 60);
    expect(ended.mutual_assistance?.status).toBe("failed");
    expect(ended.joint_planning?.status).toBe("failed");
  });

  it("never mixes the members of the two blocs", () => {
    let ladder = pass(customsUnionLadder(), "joint_planning", 200);
    ladder = pass(ladder, "economic_union", 248);
    expect([...poolingSince(ladder, "tariffs", "western").keys()].sort()).toEqual(SIX);
    expect(poolingSince(ladder, "tariffs", "eastern").has("PL")).toBe(true);
    expect(poolingSince(ladder, "tariffs", "eastern").has("FR")).toBe(false);
  });
});

describe("European integration ladder", () => {
  it("lists every treaty after the ones it can be built on", () => {
    EUROPEAN_TREATY_IDS.forEach((id, index) => {
      for (const need of EUROPEAN_TREATIES[id].prerequisites.flat())
        expect(EUROPEAN_TREATY_IDS.indexOf(need)).toBeLessThan(index);
    });
  });

  it("opens 1953 with coal and steel pooled and the shared army undecided", () => {
    const ladder = openingLadder1953(1);
    expect(pooledPowers(ladder, "FR")).toEqual(["heavy_industry"]);
    expect(pooledPowers(ladder, "UK")).toEqual([]);
    expect(treatyRefusal(ladder, "defence_community", 1)).toBe("already_open");
    expect(treatyRefusal(ladder, "common_currency", 1)).toBe("prerequisites_unmet");
  });

  it("follows history when France rejects the shared army, and allows another try later", () => {
    const failed = decideTreaty(openingLadder1953(1), "defence_community", "FR", {
      approved: false,
      decisionId: "bill-1",
      turn: 80,
    });
    expect(failed.defence_community?.status).toBe("failed");
    expect(treatyRefusal(failed, "defence_community", 81)).toBe("recently_failed");
    expect(treatyRefusal(failed, "defence_community", 80 + FAILED_TREATY_RETRY_TURNS)).toBeNull();
    // The economic road stays open.
    expect(treatyRefusal(failed, "economic_community", 81)).toBeNull();
  });

  it("reaches a federation through the shared army without a common currency", () => {
    let ladder = decideAll(openingLadder1953(1), "defence_community", 10);
    ladder = pass(ladder, "political_community", 34);
    ladder = pass(ladder, "economic_community", 49);
    ladder = pass(ladder, "customs_union", 97);
    ladder = pass(ladder, "federal_constitution", 145);
    expect(ladder.common_currency).toBeUndefined();
    expect(pooledPowers(ladder, "DE")).toEqual([
      "heavy_industry",
      "defence",
      "foreign_policy",
      "tariffs",
      "market_rules",
      "federal_budget",
    ]);
    expect(centralization(ladder, "DE")).toBe(86);
  });

  it("waits for every signatory and ignores outsiders and replays", () => {
    const start = openingLadder1953(1);
    const vote = { approved: true, decisionId: "a", turn: 5 };
    const one = decideTreaty(start, "defence_community", "DE", vote);
    expect(one.defence_community?.status).toBe("open");
    expect(decideTreaty(one, "defence_community", "UK", vote)).toBe(one);
    expect(decideTreaty(one, "defence_community", "DE", { ...vote, approved: false })).toBe(one);
    expect(
      decideTreaty(one, "defence_community", "DE", { ...vote, decisionId: "b", turn: 4 })
    ).toBe(one);
  });

  it("lets the willing go ahead with a currency and leaves the others outside", () => {
    let ladder = pass(customsUnionLadder(), "monetary_system", 145);
    ladder = pass(ladder, "single_market", 193);
    ladder = pass(ladder, "common_currency", 241, ["IT"]);
    expect(ladder.common_currency?.status).toBe("in_force");
    expect(pooledPowers(ladder, "IT")).not.toContain("monetary_policy");
    expect(pooledPowers(ladder, "FR")).toContain("monetary_policy");
  });

  it("fails a treaty for the willing as soon as too few could remain", () => {
    let ladder = openTreaty(customsUnionLadder(), "monetary_system", 145);
    for (const country of SIX.slice(0, 4))
      ladder = decideTreaty(ladder, "monetary_system", country, {
        approved: false,
        decisionId: country,
        turn: 146,
      });
    expect(ladder.monetary_system?.status).toBe("failed");
  });

  it("admits a newcomer to a treaty and everything beneath it once every member agrees", () => {
    const ladder = customsUnionLadder();
    const start = 97 + ACCESSION_SETTLED_TURNS + 100;
    expect(openApplication(ladder, "customs_union", "UK", 100)).toBe(ladder);
    expect(openApplication(ladder, "customs_union", "US", start)).toBe(ladder);
    expect(openApplication(ladder, "customs_union", "PL", start)).toBe(ladder);
    let asked = openApplication(ladder, "customs_union", "UK", start);
    expect(openApplication(asked, "customs_union", "IE", start)).toBe(asked);
    expect(openApplication(asked, "coal_steel", "UK", start)).toBe(asked);
    for (const country of SIX) {
      expect(asked.customs_union?.parties).not.toContain("UK");
      asked = decideApplication(asked, "customs_union", country, {
        approved: true,
        decisionId: country,
        turn: start + 5,
      });
    }
    expect(pooledPowers(asked, "UK")).toEqual(["heavy_industry", "tariffs", "market_rules"]);
    expect(asked.customs_union?.application).toBeUndefined();
    expect(eligibleSignatories(asked, "monetary_system", start + 60)).toContain("UK");
    // A late member's obligations start when it joins, not when the treaty began.
    expect(poolingSince(asked, "tariffs", "western").get("UK")?.turn).toBe(start + 5);
  });

  it("ends an application on one refusal or a missed deadline", () => {
    const start = 400;
    const asked = openApplication(customsUnionLadder(), "coal_steel", "UK", start);
    const refused = decideApplication(asked, "coal_steel", "FR", {
      approved: false,
      decisionId: "veto",
      turn: start + 1,
    });
    expect(refused.coal_steel?.application).toBeUndefined();
    expect(refused.coal_steel?.parties).not.toContain("UK");
    const waiting = expireTreaties(asked, start + TREATY_DECISION_TURNS - 1);
    expect(waiting.coal_steel).toBe(asked.coal_steel);
    const lapsed = expireTreaties(asked, start + TREATY_DECISION_TURNS);
    expect(lapsed.coal_steel?.application).toBeUndefined();
    expect(lapsed.coal_steel?.parties).not.toContain("UK");
  });

  it("stops waiting for a member that has left", () => {
    let asked = openApplication(customsUnionLadder(), "coal_steel", "UK", 400);
    for (const country of SIX.filter((id) => id !== "IT"))
      asked = decideApplication(asked, "coal_steel", country, {
        approved: true,
        decisionId: country,
        turn: 401,
      });
    asked = expireTreaties(leaveTreaty(asked, "coal_steel", "IT", 402), 402);
    expect(asked.coal_steel?.parties).toContain("UK");
  });

  it("takes a leaver out of everything built on the treaty it left", () => {
    const left = leaveTreaty(customsUnionLadder(), "coal_steel", "FR", 200);
    for (const id of ["coal_steel", "economic_community", "customs_union"] as const) {
      expect(left[id]?.status).toBe("in_force");
      expect(left[id]?.parties).not.toContain("FR");
    }
    expect(centralization(left, "FR")).toBe(0);
    expect(centralization(left, "DE")).toBeGreaterThan(0);
  });

  it("lapses upper treaties when the base no longer has enough members", () => {
    let ladder = customsUnionLadder();
    for (const country of ["FR", "IT", "BE", "NL"])
      ladder = leaveTreaty(ladder, "economic_community", country, 200);
    expect(ladder.economic_community?.status).toBe("failed");
    expect(ladder.customs_union?.status).toBe("failed");
    expect(ladder.coal_steel?.status).toBe("in_force");
    expect(pooledPowers(ladder, "DE")).toEqual(["heavy_industry"]);
  });

  it("settles an open treaty when the last undecided signatory leaves", () => {
    let ladder = openTreaty(customsUnionLadder(), "monetary_system", 145);
    for (const country of SIX.filter((c) => c !== "LU"))
      ladder = decideTreaty(ladder, "monetary_system", country, {
        approved: true,
        decisionId: country,
        turn: 146,
      });
    ladder = leaveTreaty(ladder, "customs_union", "LU", 147);
    expect(ladder.monetary_system).toMatchObject({ status: "in_force", effectiveTurn: 147 });
  });
});
