import { describe, expect, it } from "vitest";
import {
  regionalDescriptor,
  regionCountLabel,
  regionHasNoLocalGovernment,
} from "./districtGovernment";
import US_CLIENT_CONFIG from "@/lib/countries/us/data/clientConfig.json";

describe("regions without local government", () => {
  it("covers DC only", () => {
    expect(regionHasNoLocalGovernment("US", "DC")).toBe(true);
    expect(regionHasNoLocalGovernment("US", "OH")).toBe(false);
    expect(regionHasNoLocalGovernment("CA", "DC")).toBe(false);
  });
});

describe("region count label", () => {
  it("names DC apart from the states", () => {
    expect(regionCountLabel("US", 51, "States")).toBe("50 states and DC");
    expect(regionCountLabel("CA", 13, "Provinces")).toBe("13 provinces");
  });

  it("counts macro-regions as regions, with no DC set apart", () => {
    expect(regionCountLabel("US", 4, "States", "rp")).toBe("4 regions");
    expect(regionCountLabel("IE", 1, "Provinces", "rp")).toBe("1 region");
  });
});

describe("country description", () => {
  it("describes the four regions only where the world has them", () => {
    const text = US_CLIENT_CONFIG.config.descriptor;
    expect(text).toContain("50 states and the District of Columbia");
    expect(regionalDescriptor(text)).toBe(text);
    expect(regionalDescriptor(text, "rp")).toContain("republic with four regions, a bicameral");
  });
});
