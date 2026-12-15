// @vitest-environment happy-dom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import SectorDetailPage from "./page";

const route = vi.hoisted(() => ({ id: "corp", sectorId: "first" }));
vi.mock("next/navigation", () => ({
  useParams: () => route,
  useRouter: () => ({}),
  useSearchParams: () => new URLSearchParams("build=1"),
}));
vi.mock("@/hooks/useGameEvents", () => ({ useGameTurnStatus: () => null }));
vi.mock("@/contexts/ToastContext", () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock("@/contexts/CurrencyContext", () => ({ useCurrency: () => ({}) }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("keeps the selected sector's missing-data response when a previous sector responds late", async () => {
  const first = Promise.withResolvers<Response>();
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.endsWith("/sectors/first")) return first.promise;
    if (url.endsWith("/sectors/second")) {
      return Response.json({ error: "Second sector unavailable" }, { status: 404 });
    }
    return Response.json({});
  });

  const { rerender } = render(<SectorDetailPage />);
  route.sectorId = "second";
  rerender(<SectorDetailPage />);
  await screen.findByText("Second sector unavailable");
  await act(async () => {
    first.resolve(Response.json({ error: "First sector unavailable" }, { status: 404 }));
  });
  expect(screen.getByRole("heading").textContent).toBe("Second sector unavailable");
});
