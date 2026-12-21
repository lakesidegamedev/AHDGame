/** @vitest-environment happy-dom */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NppVoteRecordList, type NppVoteRecordItem } from "./NppVoteRecordList";

afterEach(cleanup);

function makeItem(overrides: Partial<NppVoteRecordItem> = {}): NppVoteRecordItem {
  return {
    id: "v1",
    billTitle: "Ending American Deficit",
    billHref: "/congress/bills/b1",
    scopeLabel: "Federal",
    statusLabel: "Signed Into Law",
    isOpenVote: false,
    turnLabel: "Turn 184",
    relativeTiming: "625 turns ago",
    gameMonth: "Oct 2022",
    voteLabel: "Voted Aye",
    voteTone: "gain",
    governorOutreach: false,
    forces: {
      ideology: -18,
      whip: 35.25304055228746,
      district: 0,
      donors: -10.8,
      lobbying: 0,
    },
    donorsPlainText: "Level 3 donor base opposes this bill.",
    expandByDefault: false,
    ...overrides,
  };
}

describe("NppVoteRecordList", () => {
  it("keeps stale historical vote factors collapsed by default and reveals rounded pulls on demand", () => {
    render(<NppVoteRecordList items={[makeItem()]} hasActiveOutlook={false} />);

    expect(screen.getByText("Legislative voting record")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Ending American Deficit" }).getAttribute("href")).toBe(
      "/congress/bills/b1"
    );
    expect(screen.getByText(/625 turns ago/)).toBeTruthy();
    expect(screen.getByText("Voted Aye")).toBeTruthy();

    // Factor details are hidden until requested so old votes don't flood the page.
    expect(screen.queryByText("Personal ideology")).toBeNull();
    expect(screen.queryByText(/35\.25304055228746/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Why?" }));

    expect(screen.getByText("Personal ideology")).toBeTruthy();
    expect(screen.getByText("+35.3 Aye")).toBeTruthy();
    expect(screen.getByText("-18 Nay")).toBeTruthy();
    expect(screen.getByText("-10.8 Nay")).toBeTruthy();
    expect(screen.getByText("Level 3 donor base opposes this bill.")).toBeTruthy();
    expect(screen.queryByText(/35\.25304055228746/)).toBeNull();
  });

  it("expands active open votes by default with clear Active vote labeling", () => {
    render(
      <NppVoteRecordList
        items={[
          makeItem({
            id: "open1",
            billTitle: "Infrastructure Renewal Act",
            statusLabel: "Voting Open",
            isOpenVote: true,
            voteLabel: "Leans Aye",
            expandByDefault: true,
          }),
        ]}
        hasActiveOutlook
      />
    );

    expect(screen.getByText("Current vote & legislative record")).toBeTruthy();
    expect(screen.getByText("Active vote")).toBeTruthy();
    expect(screen.getByText("Personal ideology")).toBeTruthy();
  });
});
