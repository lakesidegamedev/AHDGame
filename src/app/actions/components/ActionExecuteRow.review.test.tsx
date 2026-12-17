/** @vitest-environment happy-dom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { makeCharacter } from "@/lib/test-utils/factories";
import ActionExecuteRow from "./ActionExecuteRow";

vi.mock("@/hooks/useWorldFlags", () => ({ useWorldFlags: () => ({}) }));
vi.mock("@/contexts/CurrencyContext", () => ({ useCurrency: () => ({ baseRates: {} }) }));
vi.mock("@/lib/actions", () => ({
  BATCHABLE_ACTION_TYPES: ["campaign"],
  simulateActionBatch: (_character: unknown, _state: unknown, _action: string, count: number) => ({
    ok: true,
    totalActionPoints: count,
    netFundsChange: -100 * count,
  }),
}));

afterEach(cleanup);

it("shows the batch cost and spends only on explicit confirmation", () => {
  const onExecute = vi.fn();
  render(
    <ActionExecuteRow
      actionType="campaign"
      actionLabel="Campaign"
      character={makeCharacter({ name: "Taylor Reed", countryId: "US" })}
      homeState={null}
      blocked={false}
      executingKey={null}
      onExecute={onExecute}
    />
  );
  const button = screen.getByRole("button", { name: "Campaign 5 times" });
  fireEvent.click(button);
  const review = within(screen.getByRole("dialog"));
  expect(review.getByText("Taylor Reed")).toBeTruthy();
  expect(review.getByText("5")).toBeTruthy();
  expect(review.getByText("500", { exact: false })).toBeTruthy();
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(onExecute).not.toHaveBeenCalled();
  fireEvent.click(button);
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "Campaign 5 times" })
  );
  expect(onExecute).toHaveBeenCalledExactlyOnceWith("campaign", 5);
  expect(screen.queryByRole("dialog")).toBeNull();
});
