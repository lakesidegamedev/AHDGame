/** @vitest-environment happy-dom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import messages from "../../../../messages/en/corporations.json";
import { ExecutivePickerPanel } from "./GroupMandateDrawerPanels";
import type { GroupManagementView } from "./useGroupManagement";

const CANDIDATE_ID = "64b7f0c2a1e8f0000000abcd";

const candidate = {
  id: CANDIDATE_ID,
  sequentialId: 4021,
  name: "Ada Kessler",
  style: "cautious",
  level: 4,
  laneTurns: 12,
  hireTerms: { eligible: true, riskPremiumMult: 1, tier: "standard" },
};

const member = {
  id: "64b7f0c2a1e8f0000000beef",
  pathId: "900102",
  name: "Steelworks",
  operator: "npp",
  isRoot: false,
  canEdit: true,
  ceoTrackRecord: [],
} as unknown as GroupManagementView["members"][number];

function stubFetch(postBodies: unknown[]) {
  const mock = vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      postBodies.push(JSON.parse(String(init.body)));
      return { ok: true, json: async () => ({ success: true }) };
    }
    return {
      ok: true,
      json: async () => ({ candidates: [candidate], governanceGrade: "B" }),
    };
  });
  vi.stubGlobal("fetch", mock);
}

function mount() {
  render(
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={messages}>
      <ExecutivePickerPanel member={member} busy={false} onAppointed={async () => {}} />
    </NextIntlClientProvider>
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("ExecutivePickerPanel appoint body", () => {
  it("sends the NPP seat type and the picked executive, which the route body schema requires", async () => {
    const postBodies: unknown[] = [];
    stubFetch(postBodies);
    mount();

    fireEvent.click(await screen.findByRole("button", { name: "Appoint" }));

    await waitFor(() => expect(postBodies).toHaveLength(1));
    expect(postBodies[0]).toEqual({
      ceoType: "npp",
      forcedNppId: CANDIDATE_ID,
      preserveDirection: true,
    });
  });

  it("posts to the candidate's own subsidiary appoint endpoint", async () => {
    const postBodies: unknown[] = [];
    stubFetch(postBodies);
    mount();

    fireEvent.click(await screen.findByRole("button", { name: "Appoint" }));

    await waitFor(() => expect(postBodies).toHaveLength(1));
    expect(vi.mocked(fetch).mock.calls[1]?.[0]).toBe(
      `/api/corporations/${member.id}/subsidiary/appoint-ceo`
    );
  });
});
