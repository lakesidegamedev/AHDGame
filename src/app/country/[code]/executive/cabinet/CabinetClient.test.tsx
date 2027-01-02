/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, render } from "@testing-library/react";
import CabinetClient from "./CabinetClient";

vi.mock("./PresidentialCabinetClient", () => ({
  default: () => <div data-testid="presidential-cabinet" />,
}));
vi.mock("./ParliamentaryCabinetClient", () => ({
  default: () => <div data-testid="parliamentary-cabinet" />,
}));
vi.mock("./CabinetPlaceholder", () => ({
  default: () => <div data-testid="cabinet-placeholder" />,
}));

describe("CabinetClient", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  afterEach(() => {
    cleanup();
  });

  it("follows the LIVE system: a reformed parliamentary country lands on the presidential cabinet room", () => {
    const { getByTestId, queryByTestId } = render(
      <CabinetClient countryId="CA" governmentType="presidential" />
    );
    expect(getByTestId("presidential-cabinet")).toBeTruthy();
    expect(queryByTestId("parliamentary-cabinet")).toBeNull();
  });

  it("keeps a parliamentary country on its parliamentary roster", () => {
    const { getByTestId } = render(<CabinetClient countryId="UK" />);
    expect(getByTestId("parliamentary-cabinet")).toBeTruthy();
  });

  it("uses the compiled type when no live type is supplied (seed-presidential US)", () => {
    const { getByTestId } = render(<CabinetClient countryId="US" />);
    expect(getByTestId("presidential-cabinet")).toBeTruthy();
  });

  it("falls through to the placeholder for a country with no cabinet surface", () => {
    const { getByTestId } = render(<CabinetClient countryId="IT" />);
    expect(getByTestId("cabinet-placeholder")).toBeTruthy();
  });
});
