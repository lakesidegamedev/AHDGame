/** @vitest-environment happy-dom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ElectionResultsResponse, PresidentialNight } from "@/lib/elections/liveResults/types";
import { useLiveResultsPoll } from "./useLiveResultsPoll";

const night: PresidentialNight = {
  windowStart: "2026-12-15T00:00:00Z",
  windowEnd: "2026-12-15T01:00:00Z",
  totalEv: 538,
  evNeeded: 270,
  calledEv: {},
  statesCalled: 0,
  totalStates: 50,
  statesPollsClosed: 0,
  nextClose: null,
  feed: [],
};

function results(
  id: string,
  totalVotes: number,
  electionNight?: PresidentialNight
): ElectionResultsResponse {
  return {
    election: {
      id,
      countryId: "US",
      electionType: "president",
      state: "National",
      status: "active",
      cycle: 1,
      electionYear: 1980,
      currentTurn: 1,
      startTurn: 1,
      endTurn: 2,
      totalSeats: 1,
      night: electionNight,
    },
    candidates: [],
    units: [],
    national: null,
    isAdmin: false,
    lastUpdated: "2026-12-15T00:00:00Z",
    summary: { totalVotes, unitsReporting: 0, totalUnits: 50, unitsCalled: 0 },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function advance(ms: number) {
  await act(async () => vi.advanceTimersByTimeAsync(ms));
}

it("coalesces interval and visibility polls until the response body has been read", async () => {
  const initial = results("first", 10);
  const body = Promise.withResolvers<ElectionResultsResponse>();
  const response = Response.json({});
  vi.spyOn(response, "json").mockReturnValue(body.promise);
  const fetchMock = vi.fn<typeof fetch>();
  fetchMock
    .mockResolvedValueOnce(response)
    .mockResolvedValueOnce(Response.json(results("first", 20)));
  vi.stubGlobal("fetch", fetchMock);
  const { result } = renderHook(() => useLiveResultsPoll("first", true, initial));

  await advance(29_950);
  expect(fetchMock).not.toHaveBeenCalled();
  document.dispatchEvent(new Event("visibilitychange"));
  await advance(100);
  expect(fetchMock).toHaveBeenCalledOnce();
  await advance(30_000);
  expect(fetchMock).toHaveBeenCalledOnce();

  await act(async () => body.resolve(initial));
  expect(result.current.lastFetchedAt).toBeInstanceOf(Date);
  expect(result.current.dataVersion).toBe(0);
  await advance(30_000);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(result.current.dataVersion).toBe(1);
  expect(result.current.data.summary.totalVotes).toBe(20);
});

it("aborts old requests, resets on election changes and keeps the election night cadence", async () => {
  const previous = results("first", 10);
  const next = results("second", 20, night);
  const oldBody = Promise.withResolvers<ElectionResultsResponse>();
  const oldResponse = Response.json({});
  const readOldBody = vi.spyOn(oldResponse, "json").mockReturnValue(oldBody.promise);
  const newResponse = Promise.withResolvers<Response>();
  const fetchMock = vi.fn<typeof fetch>();
  fetchMock.mockResolvedValueOnce(oldResponse).mockReturnValue(newResponse.promise);
  vi.stubGlobal("fetch", fetchMock);
  const { result, rerender, unmount } = renderHook(
    ({ data }) => useLiveResultsPoll(data.election.id, true, data),
    { initialProps: { data: previous } }
  );

  await advance(30_000);
  expect(readOldBody).toHaveBeenCalledOnce();
  const oldSignal = fetchMock.mock.calls[0][1]?.signal;
  rerender({ data: next });
  expect(oldSignal?.aborted).toBe(true);
  expect(result.current).toEqual({ data: next, dataVersion: 0, lastFetchedAt: null });

  await act(async () => oldBody.resolve(results("first", 100)));
  expect(result.current).toEqual({ data: next, dataVersion: 0, lastFetchedAt: null });
  await advance(9_999);
  expect(fetchMock).toHaveBeenCalledOnce();
  await advance(1);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(fetchMock.mock.calls[1][0]).toBe("/api/elections/second/results");

  document.dispatchEvent(new Event("visibilitychange"));
  const newSignal = fetchMock.mock.calls[1][1]?.signal;
  unmount();
  expect(newSignal?.aborted).toBe(true);
  await advance(30_000);
  expect(fetchMock).toHaveBeenCalledTimes(2);
});
