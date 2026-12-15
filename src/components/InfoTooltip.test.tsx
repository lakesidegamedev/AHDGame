// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { InfoTooltip } from "./InfoTooltip";

afterEach(cleanup);

describe("InfoTooltip", () => {
  it("describes the focusable trigger with the portaled tooltip until blur", () => {
    const { container } = render(
      <>
        <InfoTooltip trigger={<span>Settlement</span>}>Settles next turn.</InfoTooltip>
        <button type="button">Continue</button>
      </>
    );
    const trigger = screen.getByText("Settlement").parentElement!;
    expect(trigger.tabIndex).toBe(0);
    expect(trigger.getAttribute("aria-describedby")).toBeNull();

    act(() => trigger.focus());
    const tooltip = screen.getByRole("tooltip");
    expect(container.contains(tooltip)).toBe(false);
    expect(trigger.getAttribute("aria-describedby")).toBe(tooltip.id);
    expect(tooltip.textContent).toBe("Settles next turn.");

    act(() => screen.getByRole("button", { name: "Continue" }).focus());
    expect(screen.queryByRole("tooltip")).toBeNull();
    expect(trigger.getAttribute("aria-describedby")).toBeNull();
  });

  it("adds a description to a native button and lets Escape dismiss it without moving focus", () => {
    render(
      <InfoTooltip trigger={<button aria-describedby="hint">Exchange rate</button>}>
        Rates update every turn.
      </InfoTooltip>
    );
    const button = screen.getByRole("button", { name: "Exchange rate" });
    expect(button.parentElement?.hasAttribute("tabindex")).toBe(false);

    act(() => button.focus());
    expect(button.getAttribute("aria-describedby")).toBe(`hint ${screen.getByRole("tooltip").id}`);
    fireEvent.keyDown(button, { key: "Escape" });
    expect(document.activeElement).toBe(button);
    expect(button.getAttribute("aria-describedby")).toBe("hint");
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("allows Escape to dismiss a tooltip opened by hover", () => {
    render(<InfoTooltip trigger={<span>Balance</span>}>Available funds.</InfoTooltip>);
    fireEvent.mouseEnter(screen.getByText("Balance"));
    expect(screen.getByRole("tooltip")).toBeTruthy();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("keeps a tapped tooltip open through pointer focus and closes it on the next tap", () => {
    render(<InfoTooltip trigger={<button>Balance</button>}>Available funds.</InfoTooltip>);
    const button = screen.getByRole("button", { name: "Balance" });
    fireEvent.pointerDown(button, { pointerType: "touch" });
    act(() => button.focus());
    fireEvent.click(button, { detail: 1 });
    expect(screen.getByRole("tooltip")).toBeTruthy();

    fireEvent.pointerDown(button, { pointerType: "touch" });
    fireEvent.click(button, { detail: 1 });
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("stays open when the pointer crosses into the tooltip", () => {
    vi.useFakeTimers();
    try {
      render(<InfoTooltip trigger={<span>Budget</span>}>Annual spending.</InfoTooltip>);
      const trigger = screen.getByText("Budget");
      fireEvent.mouseEnter(trigger);
      const tooltip = screen.getByRole("tooltip");
      fireEvent.mouseLeave(trigger);
      fireEvent.mouseEnter(tooltip);
      act(() => vi.advanceTimersByTime(200));
      expect(screen.queryByRole("tooltip")).toBe(tooltip);
    } finally {
      vi.useRealTimers();
    }
  });
});
