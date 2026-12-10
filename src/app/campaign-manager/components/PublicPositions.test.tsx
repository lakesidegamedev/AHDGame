// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { PublicPositions } from "./PublicPositions";
vi.mock("next-intl", () => ({
  useFormatter: () => ({ dateTime: (date: Date) => date.toISOString() }),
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
        positions: [
          {
            id: "1",
            nppName: "Roe",
            candidateName: "Lee",
            stance: "oppose",
            createdAt: "2026-12-01T10:00:00.000Z",
          },
          {
            id: "2",
            nppName: "Roe",
            candidateName: "Lee",
            stance: "support",
            createdAt: "2026-12-01T09:00:00.000Z",
          },
        ],
      }),
    })
  );
  render(<PublicPositions electionId="abc" />);
  expect(await screen.findByText("oppose: Roe Lee")).toBeTruthy();
  expect(screen.getByText("support: Roe Lee")).toBeTruthy();
  expect(screen.getByText("2026-12-01T10:00:00.000Z").getAttribute("datetime")).toBe(
    "2026-12-01T10:00:00.000Z"
  );
  expect(screen.getByText("2026-12-01T09:00:00.000Z").getAttribute("datetime")).toBe(
    "2026-12-01T09:00:00.000Z"
  );
});
