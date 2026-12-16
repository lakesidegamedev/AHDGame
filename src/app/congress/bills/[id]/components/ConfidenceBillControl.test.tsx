/** @vitest-environment happy-dom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfidenceBillControl } from "./ConfidenceBillControl";

afterEach(cleanup);

describe("confidence bill notice", () => {
  it("explains the consequences and requires confirmation", () => {
    const designate = vi.fn();
    render(<ConfidenceBillControl canDesignate onDesignate={designate} />);
    expect(screen.getByText(/your government falls/i)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Designate confidence matter" }));
    expect(designate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Confirm designation" }));
    expect(designate).toHaveBeenCalledOnce();
  });
  it("shows expired designations without threatening the successor", () => {
    render(<ConfidenceBillControl designated onDesignate={() => {}} />);
    expect(screen.getByText(/no longer active/i)).toBeTruthy();
    expect(screen.queryByText(/government falls/i)).toBeNull();
  });
});
