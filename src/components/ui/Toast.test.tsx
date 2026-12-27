/** @vitest-environment happy-dom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Toast } from "./Toast";

afterEach(cleanup);

describe("Toast stacking", () => {
  it("stacks above the modal overlay", () => {
    render(<Toast message="Blocked" variant="error" onClose={vi.fn()} />);
    const toast = screen.getByRole("status");
    const match = toast.className.match(/z-\[(\d+)\]/);
    expect(match).not.toBeNull();
    // Guided legislation modal overlays use z-50; the toast must sit above them.
    expect(Number(match![1])).toBeGreaterThan(50);
  });
});
