import { beforeEach, expect, it, vi } from "vitest";
import { ObjectId } from "mongodb";
vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn().mockResolvedValue({}) }));
vi.mock("@/lib/api/requireAuth", () => ({
  requireAuthWithCharacter: vi.fn(),
  requireHumanSessionWithCharacter: vi.fn(),
}));
vi.mock("@/lib/api/rateLimit", () => ({
  checkRateLimit: vi.fn(() => ({ ok: true })),
  rateLimitResponse: vi.fn(),
}));
vi.mock("@/lib/countries/de/settlement/germanReferendumConsent", () => ({
  consentGermanReferendum: vi.fn(),
}));
vi.mock(
  import("@/lib/countries/de/settlement/germanReferendumCampaign"),
  async (importOriginal) => ({
    ...(await importOriginal()),
    campaignPeacefulGermanReferendum: vi.fn(),
  })
);
const actor = new ObjectId();
function request(body: unknown) {
  return new Request("http://localhost/api/world/german-question?view=peaceful-reunification", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}
beforeEach(async () => {
  vi.clearAllMocks();
  const { requireHumanSessionWithCharacter } = await import("@/lib/api/requireAuth");
  vi.mocked(requireHumanSessionWithCharacter).mockResolvedValue({
    ok: true,
    user: { userId: "user", character: { _id: actor } },
  } as never);
});
it("uses the authenticated actor and forwards a specific consent selection", async () => {
  const { consentGermanReferendum } =
    await import("@/lib/countries/de/settlement/germanReferendumConsent");
  vi.mocked(consentGermanReferendum).mockResolvedValue({ ok: true, proposal: {} } as never);
  const { POST } = await import("./route");
  const proposalId = new ObjectId().toHexString();
  expect(
    (
      await POST(
        request({
          action: "consent",
          countryId: "DE",
          proposalId,
          actorId: new ObjectId().toString(),
        })
      )
    ).status
  ).toBe(200);
  expect(consentGermanReferendum).toHaveBeenCalledWith(
    {},
    { actorId: actor, countryId: "DE", proposalId }
  );
});
it("validates and forwards campaign request identity", async () => {
  const { campaignPeacefulGermanReferendum } =
    await import("@/lib/countries/de/settlement/germanReferendumCampaign");
  vi.mocked(campaignPeacefulGermanReferendum).mockResolvedValue({
    ok: true,
    actions: 1,
    funds: 40000,
    replayed: false,
  });
  const { POST } = await import("./route");
  const proposalId = new ObjectId().toHexString();
  expect(
    (
      await POST(
        request({
          action: "campaign",
          countryId: "DD",
          proposalId,
          side: "no",
          presetId: "press_conference",
          requestId: "abc",
        })
      )
    ).status
  ).toBe(200);
  expect(campaignPeacefulGermanReferendum).toHaveBeenCalledWith(
    {},
    expect.objectContaining({ actorId: actor, proposalId, requestId: "abc", target: "whole" })
  );
  expect(
    (
      await POST(
        request({
          action: "campaign",
          countryId: "DD",
          proposalId,
          side: "no",
          presetId: "press_conference",
          requestId: "",
        })
      )
    ).status
  ).toBe(400);
});
