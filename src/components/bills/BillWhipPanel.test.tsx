/** @vitest-environment happy-dom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import messages from "../../../messages/en/parties.json";
import { BillWhipPanel } from "./BillWhipPanel";

const showToast = vi.fn();
vi.mock("@/contexts/ToastContext", () => ({ useToast: () => ({ showToast }) }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("bill whip audience", () => {
  it.each(["character", "npp"])("submits the appropriate mode for %s", async (audience) => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => ({ message: "Whip issued" }) });
    vi.stubGlobal("fetch", fetchMock);
    render(
      <NextIntlClientProvider locale="en" timeZone="UTC" messages={messages}>
        <BillWhipPanel
          billId="bill-id"
          countryId="US"
          status="active"
          onWhipIssued={vi.fn()}
          whipPanel={{
            party: { id: "1", name: "Party", color: "#123456" },
            chambers: [
              {
                chamberKey: "house",
                chamberLabel: "House",
                playerWhip: { existingWhips: [], canWhip: true },
                nppWhip: { existingWhips: [], canWhip: true },
              },
            ],
          }}
        />
      </NextIntlClientProvider>
    );
    if (audience === "npp") fireEvent.click(screen.getByRole("tab", { name: "NPP whip" }));
    fireEvent.click(screen.getByRole("button", { name: "Whip FOR" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({
      audience,
      targetType: "bill",
      mode: audience === "character" ? "soft" : "hard",
    });
  });

  it("renders v7 NPP whip trust outlook and wing divergence badge on the NPP whip tab", () => {
    render(
      <NextIntlClientProvider locale="en" timeZone="UTC" messages={messages}>
        <BillWhipPanel
          billId="bill-id"
          countryId="US"
          status="active"
          onWhipIssued={vi.fn()}
          whipPanel={{
            party: { id: "1", name: "Party", color: "#123456" },
            chambers: [
              {
                chamberKey: "house",
                chamberLabel: "House",
                playerWhip: { existingWhips: [], canWhip: true },
                nppWhip: { existingWhips: [], canWhip: true },
                nppWhipOutlook: {
                  nppCount: 12,
                  wingDivergentCount: 4,
                  forLikely: 7,
                  forResistant: 5,
                  againstLikely: 9,
                  againstResistant: 3,
                  topForReason:
                    "Bill clashes sharply with ideology and home state, weakening party whip",
                  topAgainstReason: "Personal trust in the whip strengthens party discipline",
                },
              },
            ],
          }}
        />
      </NextIntlClientProvider>
    );
    expect(screen.queryByText("4 divergent wing", { exact: false })).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "NPP whip" }));
    expect(screen.getByText("4 divergent wing", { exact: false })).toBeTruthy();
    expect(screen.getByText("5 resistant", { exact: false })).toBeTruthy();
    expect(
      screen.getByText("Bill clashes sharply with ideology and home state, weakening party whip", {
        exact: false,
      })
    ).toBeTruthy();
  });
});
