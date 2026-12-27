/** @vitest-environment happy-dom */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import messages from "../../../../../../../../messages/en/layout.json";
import { ProposeStateBillModal } from "./ProposeStateBillModal";

vi.mock("@/lib/observability/fetchJson", () => ({
  fetchJson: vi
    .fn()
    .mockResolvedValue({ user: { character: { actions: 0, nationalInfluence: 100 } } }),
}));
vi.mock("@/lib/analytics/capture", () => ({ captureProductEvent: vi.fn() }));
const guided = vi.hoisted(() => ({ props: null as Record<string, unknown> | null }));
vi.mock("@/components/legislation/GuidedLegislationModal", () => ({
  GuidedLegislationModal: (props: Record<string, unknown>) => {
    guided.props = props;
    return <div data-testid="guided-legislation-modal" />;
  },
}));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("regional bill payment display", () => {
  it.each([true, false])(
    "keeps the correct action gate for state party payment %s",
    async (statePayer) => {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => [] }));
      render(
        <NextIntlClientProvider locale="en" messages={messages}>
          <ProposeStateBillModal
            stateId="SCO"
            countryId="UK"
            legislationVersion="v1"
            adminOverride={false}
            proposeViaPartyNpp
            partyNppUsesStateStrength={statePayer}
            onClose={vi.fn()}
            onSuccess={vi.fn()}
          />
        </NextIntlClientProvider>
      );
      await screen.findByText(/Balance:/);
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "Propose bill" }).hasAttribute("disabled")).toBe(
          !statePayer
        )
      );
      if (statePayer)
        expect(screen.getByText(/4 to 8 state party Political Strength/)).toBeTruthy();
    }
  );
});

describe("regional guided proposal active-bill guard", () => {
  const renderV2 = (overrides: Record<string, unknown> = {}) =>
    render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <ProposeStateBillModal
          stateId="FL"
          countryId="US"
          legislationVersion="v2"
          adminOverride={false}
          onClose={vi.fn()}
          onSuccess={vi.fn()}
          {...overrides}
        />
      </NextIntlClientProvider>
    );

  it("blocks submit and passes the active-bill flag while a bill awaits the governor", () => {
    renderV2({ hasActiveBill: true });
    expect(guided.props).toMatchObject({ canSubmit: false, hasActiveBill: true });
  });

  it("allows submit when the senator has no active state bill", () => {
    renderV2({ hasActiveBill: false });
    expect(guided.props).toMatchObject({ canSubmit: true, hasActiveBill: false });
  });

  it("keeps admin override submittable despite an active bill", () => {
    renderV2({ hasActiveBill: true, adminOverride: true });
    expect(guided.props).toMatchObject({ canSubmit: true, hasActiveBill: true });
  });
});
