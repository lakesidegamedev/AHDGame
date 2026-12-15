/** @vitest-environment happy-dom */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { expect, it, vi } from "vitest";
import messages from "../../../../../messages/de/elections.json";
import CountryMapClient from "./CountryMapClient";
import styles from "./components/atlas.module.css";

const warmup = vi.hoisted(() => vi.fn());

vi.mock("./components/USMapWithModes", () => {
  warmup();
  throw new Error("Chunk unavailable during warmup");
});
vi.mock("next/dynamic", () => ({
  default: () => () => <h1>Map renderer</h1>,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

it("keeps the overview retry usable after the optional renderer warmup rejects", async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ regions: [] }));
  vi.stubGlobal("fetch", request);
  render(
    <main>
      <NextIntlClientProvider locale="de" messages={messages} timeZone="UTC">
        <CountryMapClient
          countryId="US"
          config={{ id: "US", name: "United States", overviewPath: "/country/us" }}
        />
      </NextIntlClientProvider>
    </main>
  );

  const stageSelector = `.${styles.mapStage}`;
  const stage = screen.getByRole("status").closest(stageSelector);
  expect(stage).toBeTruthy();
  const error = await screen.findByRole("alert");
  expect(error.textContent).toBe(
    "Die Karte konnte nicht geladen werden. Bitte versuche es erneut."
  );
  expect(error.closest(stageSelector)).toBe(stage);
  expect(screen.getAllByRole("main")).toHaveLength(1);
  await waitFor(() => expect(warmup).toHaveBeenCalledOnce());

  fireEvent.click(screen.getByRole("button", { name: "Erneut versuchen" }));
  expect(await screen.findByRole("heading", { name: "Map renderer" })).toBeTruthy();
  expect(request.mock.calls.map(([url]) => url)).toEqual([
    "/api/map/overview?countryId=US",
    "/api/map/overview?countryId=US",
  ]);
});
