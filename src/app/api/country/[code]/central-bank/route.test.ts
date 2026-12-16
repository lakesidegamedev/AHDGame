import { expect, it, vi } from "vitest";
import { GET } from "./route";

vi.mock("@/lib/auth", () => ({
  getAuthUserWithCharacter: async () => ({ isAdmin: true }),
}));
vi.mock("@/lib/monetaryPolicy/queries/countryCentralBankDetail", () => ({
  loadCountryCentralBankDetail: async ({ viewer }: { viewer: { isAdmin: boolean } }) => ({
    ok: true,
    body: { isAdmin: viewer.isAdmin },
  }),
}));

it("sets no-store on central-bank detail and error responses", async () => {
  const request = new Request("http://localhost");
  const success = await GET(request, { params: Promise.resolve({ code: "US" }) });
  expect(success.status).toBe(200);
  expect(await success.json()).toEqual({ isAdmin: true });
  expect(success.headers.get("Cache-Control")).toContain("no-store");
  const error = await GET(request, { params: Promise.resolve({ code: "invalid" }) });
  expect(error.status).toBe(404);
  expect(error.headers.get("Cache-Control")).toContain("no-store");
});
