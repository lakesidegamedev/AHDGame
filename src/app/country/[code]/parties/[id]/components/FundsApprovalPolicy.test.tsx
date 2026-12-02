/** @vitest-environment happy-dom */
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import messages from "@/../messages/en/parties.json";
import { CreateProposalForm } from "./CreateProposalForm";

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("proposes an independently configured send limit in the party currency", async () => {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
  vi.stubGlobal("fetch", fetchMock);
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <CreateProposalForm
        country="RU"
        countryCode="ru"
        currencyCode="SUR"
        partyId="1"
        isChair
        currentTransactionApprovalMode="double"
        onCreated={vi.fn()}
      />
    </NextIntlClientProvider>
  );
  fireEvent.click(screen.getByRole("button", { name: "+ New proposal" }));
  fireEvent.click(screen.getByRole("button", { name: "Funds limits" }));
  fireEvent.change(screen.getByLabelText("Transaction type"), { target: { value: "send" } });
  fireEvent.change(screen.getByLabelText("Limit (SUR)"), { target: { value: "1,500" } });
  fireEvent.change(screen.getByLabelText("Approval above the limit"), {
    target: { value: "leadership_or_vote" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Submit proposal" }));
  await waitFor(() => expect(fetchMock).toHaveBeenCalled());
  expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
    type: "fundsApprovalPolicy",
    scope: "send",
    policy: { threshold: 1500, method: "leadership_or_vote" },
  });
});
