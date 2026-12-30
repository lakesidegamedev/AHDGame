import { describe, expect, it } from "vitest";
import { getCareerEventCountryId, resolveCareerHistoryLabels } from "./careerOfficeCountry";

describe("getCareerEventCountryId", () => {
  it("uses the event's own party country over the character's current country", () => {
    expect(
      getCareerEventCountryId(
        { office: { type: "caCommons", state: "CA_AB" }, partyCountryId: "CA" },
        "US"
      )
    ).toBe("CA");
  });

  it("infers a country-prefixed region id when partyCountryId is missing", () => {
    expect(
      getCareerEventCountryId({ office: { type: "primeMinister", state: "CA_AB" } }, "US")
    ).toBe("CA");
  });

  it("resolves an unprefixed state through the office type", () => {
    expect(getCareerEventCountryId({ office: { type: "senate", state: "LA" } }, "CA")).toBe("US");
    expect(getCareerEventCountryId({ office: { type: "commons", state: "LON" } }, "CA")).toBe("UK");
  });

  it("falls back to the character's country for ambiguous offices", () => {
    expect(getCareerEventCountryId({ office: { type: "governor", state: "TX" } }, "JP")).toBe("JP");
  });
});

describe("resolveCareerHistoryLabels", () => {
  // Career of a character who held office in Canada and later moved to the US.
  const careerHistory = [
    {
      type: "appointed",
      office: { type: "primeMinister", state: "CA_AB" },
      officeLabel: "Prime Minister",
      party: "17",
      partyCountryId: "CA",
    },
    {
      type: "left_office",
      office: { type: "primeMinister", state: "CA_AB" },
      officeLabel: "Prime Minister of Canada",
    },
    {
      type: "elected",
      office: { type: "caCommons", state: "CA_AB", seatsHeld: 8 },
      officeLabel: "Member of Parliament (CA_AB)",
      party: "17",
      partyCountryId: "CA",
    },
    {
      type: "appointed",
      office: { type: "parliamentaryCabinet", positionId: "government_house_leader" },
      officeLabel: "Government House Leader",
      party: "17",
      partyCountryId: "CA",
    },
    {
      type: "lost_election",
      office: { type: "senate", state: "LA" },
      officeLabel: "Senator (LA)",
      party: "2",
      partyCountryId: "US",
    },
    { type: "relocated", officeLabel: "CA_AB → LA", fromState: "CA_AB", toState: "LA" },
  ];

  const labels = resolveCareerHistoryLabels(careerHistory, "US").map((e) => e.officeLabel);

  it("keeps historical Canadian offices titled for Canada", () => {
    expect(labels[0]).toBe("Prime Minister of Canada");
    expect(labels[1]).toBe("Prime Minister of Canada");
    expect(labels[2]).toBe("Member of Parliament (CA_AB)");
    expect(labels[3]).toBe("Government House Leader");
  });

  it("still titles the character's later US office for the US", () => {
    expect(labels[4]).toBe("Senator (LA)");
  });

  it("leaves office-less events untouched", () => {
    expect(labels[5]).toBe("CA_AB → LA");
  });
});
