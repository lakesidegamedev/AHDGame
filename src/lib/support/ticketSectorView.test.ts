import { beforeEach, describe, expect, it, vi } from "vitest";
import { readTicketSectorView, containsReportedPage } from "./ticketSectorView";
import { GET } from "@/app/api/discord-bot/tickets/[number]/sector-view/route";
const f = vi.hoisted(() => ({
  ticket: vi.fn(),
  account: vi.fn(),
  turn: vi.fn(),
  page: vi.fn(),
  bot: vi.fn(),
  settlement: vi.fn(),
}));
vi.mock("@/lib/mongodb", () => ({ getDb: async () => ({}) }));
vi.mock("@/lib/db/collections/tickets", () => ({
  getTicketsCollection: () => ({ findOne: f.ticket }),
}));
vi.mock("@/lib/db/repositories/users", () => ({ usersCollection: () => ({ findOne: f.account }) }));
vi.mock("@/lib/db/repositories/gameState", () => ({
  gameStateCollection: () => ({ findOne: f.turn }),
}));
vi.mock("@/lib/corporations/queries/sectorDetail", () => ({ sectorDetailForViewer: f.page }));
vi.mock("@/lib/api/requireBotToken", () => ({ requireBotToken: f.bot }));
vi.mock("./ticketSectorSettlement", () => ({ ticketSectorSettlement: f.settlement }));
const sector = "123456789012345678901234",
  path = `/corporation/12/sector/${sector}`,
  url = `https://ahousedividedgame.com${path}`;
const report = {
  userId: "user",
  discordUserId: "reporter",
  description: "missing figures",
  messages: [{ authorId: "reporter", content: url }],
};
const render = () => readTicketSectorView("12", "12", sector, "9");
beforeEach(() => {
  vi.resetAllMocks();
  f.ticket.mockResolvedValue(report);
  f.account.mockResolvedValue({ _id: "user", role: "player", activeCharacterId: "character" });
  f.turn.mockResolvedValue({ currentTurn: 10, worldEpochId: "world" });
  f.page.mockResolvedValue(Response.json({ isCeo: true, corporation: { _id: "corp" } }));
  f.settlement.mockResolvedValue({ turn: 9 });
});
describe("private ticket sector inspection", () => {
  it("requires the private service credential before querying any ticket", async () => {
    const r = await GET(new Request("https://example.test/"), {
      params: Promise.resolve({ number: "12" }),
    });
    expect(r.status).toBe(401);
    expect(f.bot).toHaveBeenCalledWith(expect.anything(), false);
    expect(f.ticket).not.toHaveBeenCalled();
  });
  it("restricts the projection to the linked reporter on an open bug ticket and the game's own CEO check", async () => {
    const r = await render();
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toContain("no-store");
    expect(f.ticket.mock.calls[0][0]).toMatchObject({
      ticketNumber: 12,
      category: "bug",
      status: { $in: ["open", "triaging", "assessed", "in_progress"] },
    });
    expect(f.account.mock.calls[0][0]).toEqual({ _id: "user", discordId: "reporter" });
    expect(await f.page.mock.calls[0][2]()).toMatchObject({
      userId: "user",
      activeCharacterId: "character",
      role: "player",
    });
    expect(f.settlement).toHaveBeenCalledWith({}, "world", 9, "corp", sector);
  });
  it("rejects links supplied only by another participant or on another origin", async () => {
    f.ticket.mockResolvedValue({ ...report, messages: [{ authorId: "staff", content: url }] });
    expect((await render()).status).toBe(403);
    expect(containsReportedPage(`https://evil.example${path}`, path)).toBe(false);
    expect(f.page).not.toHaveBeenCalled();
  });
  it("rejects an unlinked, banned, staff, or non-CEO reporter", async () => {
    for (const acct of [null, { isBanned: true }, { role: "moderator" }]) {
      f.account.mockResolvedValueOnce(acct);
      expect((await render()).status).toBe(403);
    }
    f.page.mockResolvedValue(Response.json({ isCeo: false }));
    expect((await render()).status).toBe(403);
    expect(f.settlement).not.toHaveBeenCalled();
  });
  it("rejects snapshots spanning a turn change", async () => {
    f.turn.mockResolvedValueOnce({ currentTurn: 9, worldEpochId: "world" });
    expect((await render()).status).toBe(409);
  });
});
