// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import SubsidiarySectorTransferOffer from "./SubsidiarySectorTransferOffer";
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it("shows the incoming sites and loan before the CEO accepts", async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        offer: {
          id: "123",
          parentName: "Parent",
          expiresTurn: 125,
          sites: [{ id: "s", name: "Plant", loanOutstanding: 300, loanCurrency: "EUR" }],
        },
      }),
    })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ success: true }) });
  vi.stubGlobal("fetch", fetcher);
  render(<SubsidiarySectorTransferOffer corpId="child" />);
  expect((await screen.findByText(/Plant/)).textContent).toContain("300 EUR");
  fireEvent.click(screen.getByRole("button", { name: "Accept" }));
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
  expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual({ offerId: "123", accept: true });
  await waitFor(() => expect(screen.queryByText(/Plant/)).toBeNull());
});
