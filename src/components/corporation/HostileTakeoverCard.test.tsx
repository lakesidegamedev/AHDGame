// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HostileTakeoverCard } from "./HostileTakeoverCard";
import type { CorporationDetail } from "./CorporationPageTypes";

vi.mock("@/contexts/CurrencyContext", () => ({
  useCurrency: () => ({
    formatPrice: (n: number) => `$${n.toFixed(2)}`,
    toInternalFrom: (n: number) => n,
  }),
}));

const corporation = {
  _id: "target",
  name: "Synthetic subsidiary",
  sharePrice: 10,
  liquidCurrencyCode: "USD",
} as unknown as CorporationDetail;

function renderCard(blocked: boolean) {
  return render(
    <HostileTakeoverCard
      corporation={corporation}
      parentCorporationId="parent"
      ownershipPct={90}
      outstandingBonds={0}
      outstandingBondDebt={0}
      parentLiquidCapital={1000}
      parentLiquidCurrencyCode="USD"
      mergeBlockedByPendingGroupTransition={blocked}
      onMerged={vi.fn()}
    />
  );
}

afterEach(cleanup);

describe("HostileTakeoverCard", () => {
  it("offers the merge button when no group restructuring is in flight", () => {
    renderCard(false);
    expect(screen.getByRole("button", { name: "Merge corporation" })).toBeTruthy();
  });

  it("hides the merge button while a group merger or transfer is pending", () => {
    renderCard(true);
    expect(screen.queryByRole("button", { name: "Merge corporation" })).toBeNull();
    expect(screen.getByText(/already in progress/)).toBeTruthy();
  });
});
