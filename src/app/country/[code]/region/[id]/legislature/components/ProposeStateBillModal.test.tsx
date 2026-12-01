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
