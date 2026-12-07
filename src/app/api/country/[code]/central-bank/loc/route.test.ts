import { expect, it, vi } from "vitest";
import { GET } from "./route";

vi.mock("@/lib/mongodb", () => ({ getDb: async () => ({}) }));
vi.mock("@/lib/api/requireAuth", () => ({
  requireBasicAuth: async () => ({ ok: true, user: { userId: "borrower" } }),
}));
vi.mock("@/lib/monetaryPolicy/queries/countryCentralBankLoc", () => ({
  loadCountryCentralBankLoc: async ({ userId }: { userId: string }) => ({
    ok: true,
    body: { userId },
  }),
}));

it("sets no-store on the viewer's line of credit", async () => {
  const response = await GET(new Request("http://localhost"), {
    params: Promise.resolve({ code: "US" }),
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ userId: "borrower" });
  expect(response.headers.get("Cache-Control")).toContain("no-store");
});
