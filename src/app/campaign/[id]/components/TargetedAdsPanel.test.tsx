/** @vitest-environment happy-dom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextIntlClientProvider } from "next-intl";
import messages from "../../../../../messages/en/elections.json";
import { TargetedAdsPanel } from "./TargetedAdsPanel";

vi.mock("@/contexts/CurrencyContext", () => ({
  useCurrency: () => ({ formatFull: (value: number) => `₳${value.toLocaleString("en-US")}` }),
}));

const quote = {
  enabled: true,
  stateId: "PA",
  regions: [
    { id: "PA", name: "Pennsylvania" },
    { id: "CA", name: "California" },
  ],
  targets: [
    {
      dimension: "race",
      bucket: "white",
      label: "White voters",
      dimLabel: "Background",
      eligibleAudience: 100_000,
      cohesion: 0.75,
      cost: 200,
      currentBonus: 0,
      afterBonus: 0.05,
      available: true,
      scheduledThrough: null,
    },
  ],
  actionCost: 1,
  currentTurn: 10,
  revision: 2,
  maxCount: 3,
};
const response = (body: unknown, ok = true) => ({ ok, json: async () => body });
const fetchMock = vi.fn();
const onSpent = vi.fn();
function mount(campaignId: string | undefined = "campaign-1") {
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <TargetedAdsPanel campaignId={campaignId} onResourcesSpent={onSpent} />
    </NextIntlClientProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockResolvedValue(response(quote));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("targeted ad campaign controls", () => {
  it("shows full batch costs and submits the exact displayed quote", async () => {
    mount();
    fireEvent.change(await screen.findByLabelText("Audience"), { target: { value: "race:white" } });
    fireEvent.change(screen.getByLabelText("Number of actions"), { target: { value: "3" } });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(
      screen.getByText(/Personal cost: ₳600 from your campaign funds and 3 personal actions/)
    ).toBeDefined();
    fetchMock.mockResolvedValueOnce(response({ scheduledThrough: 12 }));
    const purchase = screen.getByRole("button", { name: "Run targeted ads" });
    await waitFor(() => expect((purchase as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(purchase);
    await waitFor(() => expect(onSpent).toHaveBeenCalledOnce());
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === "POST");
    expect(JSON.parse(post![1].body)).toEqual({
      stateId: "PA",
      dimension: "race",
      bucket: "white",
      count: 3,
      quote: { turn: 10, cost: 600, revision: 2 },
    });
    expect(screen.getByText("Targeted ad bonus updated.")).toBeDefined();
  });

  it("keeps purchases disabled while switching audiences between regions", async () => {
    mount();
    fireEvent.change(await screen.findByLabelText("Audience"), { target: { value: "race:white" } });
    fireEvent.change(screen.getByLabelText("Region"), { target: { value: "CA" } });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(
      (screen.getByRole("button", { name: "Run targeted ads" }) as HTMLButtonElement).disabled
    ).toBe(true);
    expect((screen.getByLabelText("Audience") as HTMLSelectElement).value).toBe("");
  });

  it("lets players retry a failed preview without an automatic request loop", async () => {
    fetchMock.mockResolvedValueOnce(response({ error: "Preview unavailable" }, false));
    mount();
    const retry = await screen.findByRole("button", { name: "Refresh preview" });
    expect(fetchMock).toHaveBeenCalledOnce();
    fireEvent.click(retry);
    await screen.findByLabelText("Audience");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(onSpent).not.toHaveBeenCalled();
  });

  it("shows the frozen-rule explanation for an existing race", async () => {
    fetchMock.mockResolvedValue(
      response({ enabled: false, targets: [], message: "Original campaign rules apply." })
    );
    mount();
    await screen.findByText("Original campaign rules apply.");
    expect(screen.queryByRole("button", { name: "Run targeted ads" })).toBeNull();
  });
});

it("groups shuffled demographic buckets under dimension headings", async () => {
  fetchMock.mockResolvedValue(
    response({
      ...quote,
      targets: [
        {
          dimension: "age",
          bucket: "young",
          label: "Under 30s",
          dimLabel: "Age",
          eligibleAudience: 10_000,
          cohesion: 0.5,
          cost: 200,
          currentBonus: 0,
          afterBonus: 0.01,
          available: true,
        },
        {
          dimension: "age",
          bucket: "mature",
          label: "50s and 60s",
          dimLabel: "Age",
          eligibleAudience: 20_000,
          cohesion: 0.5,
          cost: 200,
          currentBonus: 0,
          afterBonus: 0.01,
          available: true,
        },
        {
          dimension: "income",
          bucket: "low",
          label: "Lower income",
          dimLabel: "Income",
          eligibleAudience: 15_000,
          cohesion: 0.5,
          cost: 200,
          currentBonus: 0,
          afterBonus: 0.01,
          available: true,
        },
        {
          dimension: "income",
          bucket: "high",
          label: "Higher income",
          dimLabel: "Income",
          eligibleAudience: 8_000,
          cohesion: 0.5,
          cost: 200,
          currentBonus: 0,
          afterBonus: 0.01,
          available: true,
        },
      ],
    })
  );
  mount();
  const select = (await screen.findByLabelText("Audience")) as HTMLSelectElement;
  expect([...select.querySelectorAll("optgroup")].map((group) => group.label)).toEqual([
    "Age",
    "Income",
  ]);
  expect([...select.options].map((option) => option.textContent)).toEqual([
    "Choose an audience",
    "Under 30s",
    "50s and 60s",
    "Lower income",
    "Higher income",
  ]);
});

it("buys from the standing Actions endpoint without a campaign", async () => {
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <TargetedAdsPanel onResourcesSpent={onSpent} />
    </NextIntlClientProvider>
  );
  fireEvent.change(await screen.findByLabelText("Audience"), { target: { value: "race:white" } });
  expect(fetchMock.mock.calls[0][0]).toBe("/api/targeted-ads?count=1");
  fetchMock.mockResolvedValueOnce(response({ scheduledThrough: 10 }));
  fireEvent.click(screen.getByRole("button", { name: "Run targeted ads" }));
  await waitFor(() => expect(onSpent).toHaveBeenCalledOnce());
  expect(fetchMock.mock.calls.find(([, init]) => init?.method === "POST")?.[0]).toBe(
    "/api/targeted-ads"
  );
});

it("quotes and submits the chosen race on the personal actions screen", async () => {
  const race = {
    id: "abcdef1234567890abcdef12",
    office: "president",
    region: "US",
    actions: 2,
    funds: 500,
  };
  fetchMock.mockResolvedValue(response({ ...quote, fundingCampaigns: [race] }));
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <TargetedAdsPanel onResourcesSpent={onSpent} />
    </NextIntlClientProvider>
  );
  const source = await screen.findByLabelText("Pay with");
  expect((source as HTMLSelectElement).value).toBe("");
  fireEvent.change(source, { target: { value: race.id } });
  fireEvent.change(screen.getByLabelText("Audience"), { target: { value: "race:white" } });
  await screen.findByText(/Campaign cost: ₳200 from the race treasury/);
  fireEvent.click(screen.getByRole("button", { name: "Run targeted ads" }));
  await waitFor(() =>
    expect(
      fetchMock.mock.calls.some(
        ([url, req]) =>
          url === "/api/targeted-ads" &&
          req?.method === "POST" &&
          JSON.parse(req.body).fundingCampaignId === race.id
      )
    ).toBe(true)
  );
});

it("removes the previous total until a new quote matches the selected region", async () => {
  mount();
  fireEvent.change(await screen.findByLabelText("Audience"), { target: { value: "race:white" } });
  expect(screen.getByRole("region", { name: "Review your action" }).textContent).toContain(
    "White voters · Pennsylvania"
  );
  fireEvent.change(screen.getByLabelText("Region"), { target: { value: "CA" } });
  await screen.findByText("The region changed. Refresh the preview before continuing.");
  expect(screen.queryByRole("region", { name: "Review your action" })).toBeNull();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Run targeted ads" }).disabled).toBe(
    true
  );
  fetchMock.mockResolvedValueOnce(response({ ...quote, stateId: "CA" }));
  fireEvent.click(screen.getByText("Refresh preview"));
  await waitFor(() => expect(screen.queryByText("Refresh preview")).toBeNull());
  await waitFor(() =>
    expect(screen.getByLabelText<HTMLSelectElement>("Audience").disabled).toBe(false)
  );
  fireEvent.change(screen.getByLabelText("Audience"), { target: { value: "race:white" } });
  expect(screen.getByRole("region", { name: "Review your action" }).textContent).toContain(
    "White voters · California"
  );
});

it("warns when low favorability or reach limits real targeted ad vote gain", async () => {
  fetchMock.mockResolvedValue(
    response({
      ...quote,
      candidateProfile: {
        favorability: 18,
        influence: 6,
      },
    })
  );
  mount();
  fireEvent.change(await screen.findByLabelText("Audience"), { target: { value: "race:white" } });
  expect(
    screen.getByText((text) =>
      text.includes("Low base stats right now (favorability 18%, reach 6%)")
    )
  ).toBeDefined();
  expect(
    screen.getByText((text) => text.includes("Targeted ads multiply your existing voter pull"))
  ).toBeDefined();
});
