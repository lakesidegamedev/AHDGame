/** @vitest-environment happy-dom */
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CaucusCompass } from "./CaucusCompass";
import type { CaucusListEntry } from "./caucusTypes";

function entry(
  id: string,
  ideology?: { economic: number; social: number } | null
): CaucusListEntry {
  return { id, name: id, color: "#335577", ideology } as CaucusListEntry;
}

describe("caucus compass", () => {
  it("shows one plot with party and all declared caucuses, omitting legacy records", () => {
    const { container } = render(
      <CaucusCompass
        party={{ economic: 0, social: 1 }}
        caucuses={[
          entry("First", { economic: -2, social: 3 }),
          entry("Second", { economic: 2, social: -1 }),
          entry("Legacy"),
        ]}
      />
    );
    expect(container.querySelectorAll("svg")).toHaveLength(1);
    const legend = within(screen.getByRole("list", { name: "Compass legend" }));
    expect(legend.getByText(/P · National party/)).toBeTruthy();
    expect(legend.getByText(/1 · First/)).toBeTruthy();
    expect(legend.getByText(/2 · Second/)).toBeTruthy();
    expect(legend.queryByText(/Legacy/)).toBeNull();
  });

  it("groups coincident caucuses and the party without hiding their identities", () => {
    const { container } = render(
      <CaucusCompass
        party={{ economic: 0, social: 0 }}
        caucuses={[
          entry("First", { economic: 0, social: 0 }),
          entry("Second", { economic: 0, social: 0 }),
        ]}
      />
    );
    const legend = within(screen.getByRole("list", { name: "Compass legend" }));
    expect(legend.getByText(/1 · First/)).toBeTruthy();
    expect(legend.getByText(/1 · Second/)).toBeTruthy();
    expect(container.querySelector("svg")?.textContent).toContain("P·1");
  });
});
