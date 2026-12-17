import { describe, expect, it } from "vitest";
import { createTranslator, type AbstractIntlMessages } from "next-intl";
import enCatalog from "../../../messages/en/nav.json";
import deCatalog from "../../../messages/de/nav.json";
import { buildDesktopMenus, type NavTranslator, type DesktopMenusInput } from "./dockMenus";

function translatorFor(locale: "en" | "de", catalog: AbstractIntlMessages): NavTranslator {
  const translator = createTranslator({
    locale,
    messages: catalog,
    namespace: "nav",
    onError: (error) => {
      throw error;
    },
  });
  return Object.assign(
    (key: string, values?: Record<string, string | number>) =>
      translator(key as Parameters<typeof translator>[0], values),
    { has: (key: string) => translator.has(key as Parameters<typeof translator.has>[0]) }
  );
}

function buildHelpMenu(playerSurveyAvailable: boolean) {
  const input: DesktopMenusInput = {
    t: translatorFor("en", enCatalog),
    build: (key) => key === "help",
    showProfile: true,
    pageCountry: "US",
    userCountry: "US",
    countryName: () => "United States",
    nationalDetailSections: [],
    stateLegislatureLabel: "",
    staffSubItems: [],
    showWiki: false,
    playerSurveyAvailable,
  };
  return buildDesktopMenus(input).help;
}

describe("player survey nav link", () => {
  it("appears in the help resources when a survey matches the player", () => {
    const help = buildHelpMenu(true);
    const resources = help?.groups.find((group) => group.id === "resources");
    expect(resources?.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "playerSurvey", href: "/survey", label: "Player survey" }),
      ])
    );
  });

  it("is hidden when no survey matches the player", () => {
    const help = buildHelpMenu(false);
    const items = help?.groups.flatMap((group) => group.items) ?? [];
    expect(items.find((item) => item.id === "playerSurvey")).toBeUndefined();
  });

  it("resolves the label in both catalogs", () => {
    expect(
      buildDesktopMenus({
        t: translatorFor("de", deCatalog),
        build: (key) => key === "help",
        showProfile: true,
        pageCountry: "US",
        userCountry: "US",
        countryName: () => "United States",
        nationalDetailSections: [],
        stateLegislatureLabel: "",
        staffSubItems: [],
        showWiki: false,
        playerSurveyAvailable: true,
      }).help?.groups[0]?.items.find((item) => item.id === "playerSurvey")?.label
    ).toBe("Spielerumfrage");
  });
});
