// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { PublicPositions } from "./PublicPositions";
vi.mock("next-intl", () => ({
  useTranslations: () => (key: string, values?: { npp: string; candidate: string }) =>
    `${key}: ${values?.npp} ${values?.candidate}`,
}));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it("shows a public opposition statement on the race", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        positions: [{ id: "1", nppName: "Roe", candidateName: "Lee", stance: "oppose" }],
      }),
    })
  );
  render(<PublicPositions electionId="abc" />);
  expect(await screen.findByText("oppose: Roe Lee")).toBeTruthy();
});
