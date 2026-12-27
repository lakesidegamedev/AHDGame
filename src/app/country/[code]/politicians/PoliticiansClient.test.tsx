/**
 * @vitest-environment happy-dom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, fireEvent } from "@testing-library/react";
import PoliticiansClient from "./PoliticiansClient";
import type { PoliticianData } from "@/lib/politicians/types";

const route = vi.hoisted(() => ({ code: "us" }));
vi.mock("next/navigation", () => ({
  useParams: () => route,
}));
vi.mock("@/hooks/useWorldFlags", () => ({
  useWorldFlags: () => ({ preset: "2019-default" }),
}));

afterEach(() => {
  cleanup();
  route.code = "us";
  vi.unstubAllGlobals();
});

function politician(partial: Partial<PoliticianData> & { id: string }): PoliticianData {
  return {
    name: `Pol ${partial.id}`,
    party: "1",
    partyName: "Democratic Party",
    partyColor: "#3b82f6",
    countryId: "US",
    homeState: "PA",
    homeStateName: "Pennsylvania",
    currentOffice: "Senator",
    officeType: "senate",
    politicalInfluence: 50,
    nationalInfluence: 50,
    favorability: 55,
    funds: 1000,
    isNPP: false,
    ...partial,
  } as PoliticianData;
}

const ROSTER: PoliticianData[] = [
  politician({
    id: "a",
    name: "Abigail Whitmore",
    nationalInfluence: 94.2,
    currentOffice: "President",
    officeType: "president",
  }),
  politician({ id: "b", name: "Jonas Calloway", nationalInfluence: 47.1 }),
  politician({ id: "n", name: "Robo Delegate", nationalInfluence: 30, isNPP: true, funds: null }),
];

function renderList() {
  return render(
    <PoliticiansClient initialPoliticians={ROSTER} initialStats={{ playerCount: 2, nppCount: 1 }} />
  );
}

describe("PoliticiansClient ranked list", () => {
  it("renders the column-header ladder with PLAYER badges and the office column", () => {
    renderList();
    expect(screen.getByText("Influence")).toBeTruthy(); // column headers present
    expect(screen.getByText("President")).toBeTruthy(); // office column content
    expect(screen.getAllByText("PLAYER")).toHaveLength(2);
    expect(screen.getByText("94.2")).toBeTruthy();
  });

  it("hides NPPs by default and shows them when Players only is toggled off", () => {
    renderList();
    expect(screen.queryByText("Robo Delegate")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Players only" }));
    expect(screen.getByText("Robo Delegate")).toBeTruthy();
  });

  it("scales every influence bar to the current leader", () => {
    const { container } = renderList();
    const bars = [...container.querySelectorAll("span[style]")]
      .map((el) => (el as HTMLElement).style.width)
      .filter(Boolean);
    expect(bars[0]).toBe("100%");
    expect(parseFloat(bars[1])).toBeCloseTo(50, 0);
  });

  it("swaps the favorability column for funds when sorting by funds", () => {
    renderList();
    fireEvent.change(screen.getByLabelText("Sort"), { target: { value: "funds" } });
    expect(screen.getByText("Funds")).toBeTruthy();
    expect(screen.queryByText("Favorability")).toBeNull();
  });

  it("filters by party via the dropdown", () => {
    render(
      <PoliticiansClient
        initialPoliticians={[
          ...ROSTER,
          politician({ id: "r", name: "Rival Person", party: "2", partyName: "Republican Party" }),
        ]}
        initialStats={{ playerCount: 3, nppCount: 1 }}
      />
    );
    fireEvent.change(screen.getByLabelText("Party"), { target: { value: "2" } });
    expect(screen.getByText("Rival Person")).toBeTruthy();
    expect(screen.queryByText("Abigail Whitmore")).toBeNull();
  });

  it("shows matches in batches and applies search to the whole roster", () => {
    const roster = Array.from({ length: 102 }, (_, index) =>
      politician({
        id: String(index),
        name: `Person ${index + 1}`,
        nationalInfluence: 102 - index,
      })
    );
    render(
      <PoliticiansClient
        initialPoliticians={roster}
        initialStats={{ playerCount: roster.length, nppCount: 0 }}
      />
    );
    expect(screen.getAllByTestId("politician-row")).toHaveLength(50);
    expect(screen.getByText("102 of 102")).toBeTruthy();
    expect(screen.queryByText("Person 102")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(screen.getAllByTestId("politician-row")).toHaveLength(100);
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(screen.getByText("Person 102")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();

    const search = screen.getByRole("textbox");
    fireEvent.change(search, { target: { value: "Person" } });
    expect(screen.getAllByTestId("politician-row")).toHaveLength(50);
    fireEvent.change(search, { target: { value: "Person 102" } });
    expect(screen.getAllByTestId("politician-row")).toHaveLength(1);
    expect(screen.getByText("Person 102")).toBeTruthy();
  });

  it("aborts superseded countries and keeps filters applied to the latest response", async () => {
    const olderBody = Promise.withResolvers<unknown>();
    const olderResponse = Response.json({});
    const readOlderBody = vi.spyOn(olderResponse, "json").mockReturnValue(olderBody.promise);
    const latestResponse = Promise.withResolvers<Response>();
    const fetchMock = vi.fn<typeof fetch>();
    fetchMock.mockResolvedValueOnce(olderResponse).mockReturnValueOnce(latestResponse.promise);
    vi.stubGlobal("fetch", fetchMock);
    const page = () => (
      <PoliticiansClient
        initialPoliticians={ROSTER}
        initialStats={{ playerCount: 2, nppCount: 1 }}
      />
    );
    const { rerender } = render(page(), { reactStrictMode: true });
    expect(fetchMock).not.toHaveBeenCalled();

    route.code = "ca";
    await act(async () => rerender(page()));
    expect(readOlderBody).toHaveBeenCalledOnce();
    const olderSignal = fetchMock.mock.calls[0][1]?.signal;
    expect(fetchMock.mock.calls[0][0]).toBe("/api/country/ca/politicians");

    route.code = "uk";
    rerender(page());
    expect(olderSignal?.aborted).toBe(true);
    expect(fetchMock.mock.calls[1][0]).toBe("/api/country/uk/politicians");
    expect(screen.queryByText("Abigail Whitmore")).toBeNull();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "match" } });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await act(async () => {
      latestResponse.resolve(
        Response.json({
          politicians: [
            politician({ id: "latest", name: "Current Match" }),
            politician({ id: "filtered", name: "Filtered Out" }),
          ],
          playerCount: 2,
          nppCount: 3,
        })
      );
    });
    expect(screen.getByText("Current Match")).toBeTruthy();
    expect(screen.queryByText("Filtered Out")).toBeNull();

    await act(async () => {
      olderBody.resolve({
        politicians: [politician({ id: "stale", name: "Stale Match" })],
        playerCount: 1,
        nppCount: 0,
      });
    });
    expect(screen.queryByText("Stale Match")).toBeNull();
    expect(screen.getByText("Current Match")).toBeTruthy();
    expect(screen.getByText("2 players · 3 NPPs")).toBeTruthy();
  });
});
