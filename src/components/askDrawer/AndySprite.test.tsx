// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { ANDY_STATES, AndySprite } from "./AndySprite";

describe("AndySprite", () => {
  it("shows the requested state's row from the bundled sheet, crisp at whole-number scale", () => {
    const { container } = render(<AndySprite mood="thinking" scale={2} />);
    const el = container.querySelector("[data-andy-mood]") as HTMLElement;
    expect(el.dataset.andyMood).toBe("thinking");
    expect(el.style.backgroundImage).toContain("/ask/andy-M.webp");
    expect(el.style.width).toBe("80px");
    expect(el.style.backgroundPosition).toBe(`0px -${ANDY_STATES.thinking.row * 80}px`);
    expect(el.getAttribute("aria-hidden")).toBe("true");
  });

  it("knows every one of the sheet's 45 rows once, within the sheet's 10 columns", () => {
    const states = Object.values(ANDY_STATES);
    expect(states).toHaveLength(45);
    expect(new Set(states.map((s) => s.row)).size).toBe(45);
    for (const state of states) {
      expect(state.row).toBeGreaterThanOrEqual(0);
      expect(state.row).toBeLessThan(45);
      expect(state.frames).toBeGreaterThan(0);
      expect(state.frames).toBeLessThanOrEqual(10);
    }
    expect(ANDY_STATES.alert.row).toBe(8);
    expect(ANDY_STATES.sleeping.loop).toBe(true);
    expect(ANDY_STATES.look_right).toMatchObject({ row: 44, frames: 2 });
  });
});
