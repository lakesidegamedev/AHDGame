// @vitest-environment happy-dom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AntitrustCourtPanel } from "./AntitrustCourtPanel";

const pair = {
  respondentId: "parent",
  respondentName: "Parent",
  targetId: "child",
  targetName: "Child",
};

describe("AntitrustCourtPanel", () => {
  it("files the selected named holding and lets a justice vote", async () => {
    const onFile = vi.fn().mockResolvedValue(undefined);
    const onVote = vi.fn().mockResolvedValue(undefined);
    render(
      <AntitrustCourtPanel
        eligiblePairs={[pair]}
        cases={[{ ...pair, id: "case", decideByTurn: 12, status: "pending", votingOpen: true }]}
        canFile
        canVote
        onFile={onFile}
        onVote={onVote}
      />
    );
    fireEvent.change(screen.getByLabelText("Company and holding"), {
      target: { value: "parent:child" },
    });
    fireEvent.click(screen.getByRole("button", { name: "File case" }));
    await waitFor(() => expect(onFile).toHaveBeenCalledWith(pair));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Order disposal" }).hasAttribute("disabled")).toBe(
        false
      )
    );
    fireEvent.click(screen.getByRole("button", { name: "Order disposal" }));
    await waitFor(() => expect(onVote).toHaveBeenCalledWith("case", "order"));
  });

  it("hides filing and voting controls without office authority", () => {
    render(
      <AntitrustCourtPanel
        eligiblePairs={[pair]}
        cases={[{ ...pair, id: "case", decideByTurn: 12, status: "pending", votingOpen: true }]}
        canFile={false}
        canVote={false}
        onFile={vi.fn()}
        onVote={vi.fn()}
      />
    );
    expect(screen.queryByRole("button", { name: "File case" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Order disposal" })).toBeNull();
  });
});
