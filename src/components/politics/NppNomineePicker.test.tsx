/**
 * @vitest-environment happy-dom
 */
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { NppNomineePicker } from "./NppNomineePicker";

describe("NppNomineePicker", () => {
  const candidates = [
    {
      id: "npp-1",
      name: "Alice Mercer",
      party: "Labour",
      ideologyLabel: "Moderate Left",
      competence: 82,
      confirmationOdds: 74,
    },
    {
      id: "npp-2",
      name: "Marcus Hale",
      party: "Conservative",
      ideologyLabel: "Center Right",
      competence: 90,
      confirmationOdds: 38,
    },
  ];

  it("filters by search and party and selects a candidate", () => {
    const onSelect = vi.fn();
    render(
      <NppNomineePicker
        title="Pick a Cabinet Nominee"
        candidates={candidates}
        selectedId={null}
        onSelect={onSelect}
        rpInstantLabel="RP Mode: Instant slot"
      />
    );
    expect(screen.getByText("RP Mode: Instant slot")).toBeTruthy();
    expect(screen.getByText("74% likely")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Filter by party"), { target: { value: "Labour" } });
    expect(screen.getByText("Alice Mercer")).toBeTruthy();
    expect(screen.queryByText("Marcus Hale")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /Alice Mercer/i }));
    expect(onSelect).toHaveBeenCalledWith("npp-1");
  });
});
