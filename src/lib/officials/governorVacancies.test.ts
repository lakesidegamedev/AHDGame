import { describe, expect, it } from "vitest";
import { buildGovernorVacancies } from "./governorVacancies";

describe("buildGovernorVacancies", () => {
  it("lists state ids rather than an undefined abbreviation", () => {
    // Production `states` rows carry `_id` (e.g. "NJ") and `countryId`, never `abbreviation`.
    const vacancies = buildGovernorVacancies(
      [
        { _id: "NJ", countryId: "US" },
        { _id: "WY", countryId: "US" },
      ],
      [{ state: "NJ", countryId: "US" }]
    );

    expect(vacancies).toEqual([{ state: "WY", countryId: "US" }]);
    expect(vacancies.every((vacancy) => typeof vacancy.state === "string")).toBe(true);
  });

  it("keeps provinces and regions with a governor office and skips countries without one", () => {
    const vacancies = buildGovernorVacancies(
      [
        { _id: "CA_ON", countryId: "CA" },
        { _id: "ES_MAD", countryId: "ES" },
        { _id: "HI", countryId: "US" },
      ],
      []
    );

    expect(vacancies).toEqual([
      { state: "CA_ON", countryId: "CA" },
      { state: "HI", countryId: "US" },
    ]);
  });

  it("matches a seated governor by country and region id, defaulting legacy rows to US", () => {
    const vacancies = buildGovernorVacancies(
      [
        { _id: "NJ", countryId: "US" },
        { _id: "CA_ON", countryId: "CA" },
      ],
      [{ state: "NJ" }]
    );

    expect(vacancies).toEqual([{ state: "CA_ON", countryId: "CA" }]);
  });

  it("drops rows with no usable region id", () => {
    expect(buildGovernorVacancies([{}, { _id: "", countryId: "US" }, { _id: "NJ" }], [])).toEqual(
      []
    );
  });
});
