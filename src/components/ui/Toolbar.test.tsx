/**
 * @vitest-environment happy-dom
 */
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { Toolbar, ToolbarButton, ToolbarInput, ToolbarSelect, ToolbarToggle } from "./Toolbar";

describe("Toolbar shared controls", () => {
  it("renders uniform h-8 controls across selects, inputs, buttons, and toggles", () => {
    const onToggle = vi.fn();
    render(
      <Toolbar justify="between">
        <ToolbarSelect aria-label="Filter type" defaultValue="all">
          <option value="all">All</option>
          <option value="energy">Energy</option>
        </ToolbarSelect>
        <ToolbarInput aria-label="Search" placeholder="Filter" />
        <ToolbarToggle pressed onClick={onToggle}>
          Available only
        </ToolbarToggle>
        <ToolbarButton tone="primary">New sector</ToolbarButton>
      </Toolbar>
    );

    expect(screen.getByLabelText("Filter type").className).toContain("h-8");
    expect(screen.getByLabelText("Search").className).toContain("h-8");
    const toggle = screen.getByRole("button", { name: "Available only" });
    expect(toggle.className).toContain("h-8");
    expect(toggle.className).toContain("bg-primary");
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "New sector" }).className).toContain("h-8");

    fireEvent.click(toggle);
    expect(onToggle).toHaveBeenCalledTimes(1);
  });
});
