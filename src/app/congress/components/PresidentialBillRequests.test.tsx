/** @vitest-environment happy-dom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PresidentialBillRequests } from "./PresidentialBillRequests";

afterEach(() => vi.unstubAllGlobals());
describe("presidential request UI", () => {
  it("creates a request without introducing a bill", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ requests: [] }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<PresidentialBillRequests canCreate />);
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Clean water" } });
    fireEvent.change(screen.getByLabelText("Request"), {
      target: { value: "Ask Congress to act" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Request legislation" }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/congress/presidential-bill-requests",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ title: "Clean water", summary: "Ask Congress to act" }),
        })
      )
    );
    expect(fetchMock.mock.calls.every(([url]) => url !== "/api/congress/bills")).toBe(true);
  });
  it("offers an open request for sponsorship and links a sponsored bill", async () => {
    const sponsor = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          requests: [
            {
              id: "1",
              title: "Water",
              summary: "Protect water",
              status: "open",
              presidentName: "President",
              billId: null,
            },
            {
              id: "2",
              title: "Health",
              summary: "Protect health",
              status: "sponsored",
              presidentName: "President",
              sponsorName: "Member",
              billId: "123",
            },
          ],
        }),
      })
    );
    render(<PresidentialBillRequests onSponsor={sponsor} />);
    fireEvent.click(await screen.findByRole("button", { name: "Sponsor request" }));
    expect(sponsor).toHaveBeenCalledWith(
      expect.objectContaining({ id: "1", title: "Water", summary: "Protect water" })
    );
    expect(screen.getByRole("link", { name: "View bill" }).getAttribute("href")).toBe(
      "/congress/bills/123"
    );
  });
  it("keeps earlier requests visible when loading older open requests", async () => {
    const request = (id: string, title: string) => ({
      id,
      title,
      summary: "Summary",
      status: "open",
      presidentName: "President",
      billId: null,
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ requests: [request("2", "Newest")], nextOpen: "2" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ requests: [request("1", "Earlier")], nextOpen: null }),
      });
    vi.stubGlobal("fetch", fetchMock);
    render(<PresidentialBillRequests />);
    fireEvent.click(await screen.findByRole("button", { name: "Show more open requests" }));
    expect(await screen.findByText("Earlier")).toBeTruthy();
    expect(screen.getByText("Newest")).toBeTruthy();
    expect(fetchMock).toHaveBeenLastCalledWith(
      "/api/congress/presidential-bill-requests?before=2",
      { cache: "no-store" }
    );
  });
});
