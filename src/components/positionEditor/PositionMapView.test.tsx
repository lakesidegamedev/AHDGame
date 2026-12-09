/**
 * @vitest-environment happy-dom
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CDN_GEO } from "@/lib/images/cdnUrls";
import { PositionMapView } from "./PositionMapView";

vi.mock("@/components/USAMapPaths", () => ({
  USAMapPaths: ({ onStateClick }: { onStateClick: (id: string) => void }) => (
    <button onClick={() => onStateClick("OH")}>US map</button>
  ),
}));
vi.mock("@/components/UKMapPaths", () => ({ UKMapPaths: () => <div>UK map</div> }));
vi.mock("@/components/GermanyMapPaths", () => ({ GermanyMapPaths: () => <div>Germany map</div> }));
vi.mock("@/components/JapanMapPaths", () => ({ JapanMapPaths: () => <div>Japan map</div> }));
vi.mock("@/components/RegionMapPaths", () => ({
  RegionMapPaths: ({
    geoUrl,
    width,
    height,
  }: {
    geoUrl: string;
    width: number;
    height: number;
  }) => <div>{`${geoUrl} ${width}x${height}`}</div>,
}));

describe("PositionMapView", () => {
  it("uses the chosen country's preset and map", async () => {
    const fetchPreset = vi.fn().mockResolvedValue({
      json: async () => ({
        states: [{ stateId: "OH", lean: { economic: 0, social: 0, display: 0 } }],
      }),
    });
    vi.stubGlobal("fetch", fetchPreset);
    render(<PositionMapView />);

    fireEvent.click(await screen.findByRole("button", { name: "US map" }));
    expect(screen.getByRole("heading", { name: "OH" })).toBeTruthy();
    expect(fetchPreset).toHaveBeenLastCalledWith(
      "/api/admin/position-editor/preset?era=2019&country=US",
      expect.objectContaining({ signal: expect.anything() })
    );

    const countryPicker = screen.getByRole("combobox", { name: "Country" });
    for (const [country, map] of [
      ["UK", "UK map"],
      ["DE", "Germany map"],
      ["JP", "Japan map"],
      ["IE", `${CDN_GEO.ieRegions} 300x440`],
      ["BR", `${CDN_GEO.brRegions} 300x440`],
      ["CN", `${CDN_GEO.cnRegions} 500x440`],
    ]) {
      fireEvent.change(countryPicker, { target: { value: country } });
      expect(await screen.findByText(map)).toBeTruthy();
      await waitFor(() => {
        expect(fetchPreset).toHaveBeenLastCalledWith(
          `/api/admin/position-editor/preset?era=2019&country=${country}`,
          expect.objectContaining({ signal: expect.anything() })
        );
        expect(screen.queryByRole("heading", { name: "OH" })).toBeNull();
      });
    }
  });
});
