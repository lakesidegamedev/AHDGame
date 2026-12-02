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

it("submits the chosen committee member with the displayed removal and election identities", async () => {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
  vi.stubGlobal("fetch", fetchMock);
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <CreateProposalForm
        country="US"
        countryCode="us"
        partyId="1"
        isChair={false}
        currentTransactionApprovalMode="double"
        onCreated={vi.fn()}
        interimChairOpportunity={{
          vacancyId: "vacancy",
          electionId: "election",
          candidates: [{ id: "vice", name: "Vice member" }],
        }}
      />
    </NextIntlClientProvider>
  );
  fireEvent.click(screen.getByRole("button", { name: "+ New proposal" }));
  fireEvent.click(screen.getByRole("button", { name: "Interim chair" }));
  fireEvent.change(screen.getByLabelText("Committee member to appoint"), {
    target: { value: "vice" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Submit proposal" }));
  await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
  expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
    type: "interimChairAppointment",
    targetCharacterId: "vice",
    vacancyId: "vacancy",
    electionId: "election",
  });
});
