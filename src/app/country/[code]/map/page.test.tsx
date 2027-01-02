import { beforeEach, describe, expect, it, vi } from "vitest";
import CountryMapPage, { generateMetadata } from "./page";
import { getDb } from "@/lib/mongodb";
import { getGameStateCore } from "@/lib/gameState";
import { resolveCountryIdentity } from "@/lib/country/countryIdentity";

vi.mock("@/lib/mongodb", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/gameState", () => ({ getGameStateCore: vi.fn() }));
vi.mock("@/lib/country/countryIdentity", () => ({ resolveCountryIdentity: vi.fn() }));
vi.mock("./CountryMapClient", () => ({ default: vi.fn() }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(resolveCountryIdentity).mockResolvedValue({
    name: "United States",
    flagEmoji: "",
    governmentType: "presidential",
    governmentTypeLabel: "Presidential Republic",
    executiveTitle: "President",
    executiveLabel: "Office of the President",
    descriptor: "A federal presidential republic.",
  });
});

describe("country map country validation", () => {
  it.each(["UA", "not-a-country", "constructor", "__proto__"])(
    "returns notFound before country-state lookup in metadata (%s)",
    async (code) => {
      await expect(generateMetadata({ params: Promise.resolve({ code }) })).rejects.toThrow(
        "NEXT_HTTP_ERROR_FALLBACK;404"
      );
      expect(getDb).not.toHaveBeenCalled();
      expect(getGameStateCore).not.toHaveBeenCalled();
      expect(resolveCountryIdentity).not.toHaveBeenCalled();
    }
  );

  it("returns notFound from the page for an unknown country", async () => {
    await expect(CountryMapPage({ params: Promise.resolve({ code: "UA" }) })).rejects.toThrow(
      "NEXT_HTTP_ERROR_FALLBACK;404"
    );
  });

  it.each([
    ["us", "/usa-regions.json"],
    ["uk", undefined],
  ])("passes only the geometry preload needed by the %s map", async (code, url) => {
    const page = await CountryMapPage({ params: Promise.resolve({ code }) });
    expect(page.props.usaGeometryUrl).toBe(url);
  });

  it("keeps runtime identity in metadata for a known country", async () => {
    const metadata = await generateMetadata({ params: Promise.resolve({ code: "us" }) });
    expect(metadata.title).toBe("United States Map | A House Divided");
    expect(resolveCountryIdentity).toHaveBeenCalled();
  });
});
