/** @vitest-environment happy-dom */
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import VacanciesPanel from "./VacanciesPanel";

vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    className,
  }: {
    children: ReactNode;
    href: string;
    className?: string;
  }) => (
    <a href={href} className={className}>
      {children}
    </a>
  ),
}));

vi.mock("@/components/StateFlag", () => ({ StateFlag: () => null }));

vi.mock("../governors/AppointSenatorModal", () => ({ default: () => null }));

describe("VacanciesPanel", () => {
  it("links each vacancy to its own country's region page", () => {
    render(
      <VacanciesPanel
        senateVacancies={[{ state: "NJ", senateClass: 2 }]}
        houseVacancies={[]}
        governorVacancies={[{ state: "CA_ON", countryId: "CA" }]}
        isGovernor={false}
      />
    );

    expect(screen.getByText("NJ, Class 2").closest("a")?.getAttribute("href")).toBe(
      "/country/us/region/NJ"
    );
    expect(screen.getByText("ON (vacant)").closest("a")?.getAttribute("href")).toBe(
      "/country/ca/region/ON"
    );
  });

  it("renders a vacancy with a missing region code without throwing", () => {
    expect(() =>
      render(
        <VacanciesPanel
          senateVacancies={[]}
          houseVacancies={[]}
          governorVacancies={[{ state: undefined as unknown as string, countryId: "US" }]}
          isGovernor={false}
        />
      )
    ).not.toThrow();
  });
});
