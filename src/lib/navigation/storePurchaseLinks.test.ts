import { describe, expect, it } from "vitest";
import type { MobileDockPayload } from "./mobileDockPayload";
import { isExternalPurchaseHref, stripExternalPurchaseLinks } from "./storePurchaseLinks";

describe("isExternalPurchaseHref", () => {
  it("matches Patreon on the real host and its subdomains", () => {
    expect(isExternalPurchaseHref("https://www.patreon.com/cw/AHouseDividedGame/membership")).toBe(
      true
    );
    expect(isExternalPurchaseHref("https://patreon.com/cw/AHouseDividedGame")).toBe(true);
    expect(isExternalPurchaseHref("HTTPS://WWW.PATREON.COM/cw/AHouseDividedGame/membership")).toBe(
      true
    );
  });

  it("matches the supporter wall on lakesidegames.net only", () => {
    expect(isExternalPurchaseHref("https://lakesidegames.net/supporters")).toBe(true);
    expect(isExternalPurchaseHref("https://lakesidegames.net/supporters/")).toBe(true);
    expect(isExternalPurchaseHref("https://www.lakesidegames.net/supporters")).toBe(true);
  });

  it("ignores lookalike hosts and paths that merely contain the name", () => {
    expect(isExternalPurchaseHref("https://evil.example/patreon.com")).toBe(false);
    expect(isExternalPurchaseHref("https://patreon.com.evil.example/membership")).toBe(false);
    expect(isExternalPurchaseHref("https://evil.example/lakesidegames.net/supporters")).toBe(false);
    expect(isExternalPurchaseHref("https://lakesidegames.net.evil.example/supporters")).toBe(false);
    expect(isExternalPurchaseHref("https://lakesidegames.net/guides")).toBe(false);
    expect(isExternalPurchaseHref("https://patreon.com@evil.example/membership")).toBe(false);
    expect(isExternalPurchaseHref("/supporters")).toBe(false);
  });

  it("leaves ordinary game links alone", () => {
    expect(isExternalPurchaseHref("/wiki")).toBe(false);
    expect(isExternalPurchaseHref("https://discord.gg/DmF8zJJuqN")).toBe(false);
    expect(isExternalPurchaseHref("mailto:admin@ahousedividedgame.com")).toBe(false);
  });
});

describe("stripExternalPurchaseLinks", () => {
  const payload = (): MobileDockPayload => ({
    version: 1,
    tabs: [],
    sheets: {
      more: {
        title: "More",
        sections: [
          {
            id: "support",
            title: "Support",
            links: [
              { id: "patreon", label: "Patreon", href: "https://www.patreon.com/cw/x" },
              {
                id: "supporters",
                label: "Supporters",
                href: "https://lakesidegames.net/supporters",
              },
              { id: "lookalike", label: "Lookalike", href: "https://evil.example/patreon.com" },
              { id: "wiki", label: "Wiki", href: "/wiki" },
            ],
          },
          {
            id: "purchase-only",
            title: "Patreon",
            links: [{ id: "other", label: "Patreon", href: "https://patreon.com/cw/y" }],
          },
        ],
      },
    },
  });

  it("removes purchase links and drops sections left empty, keeping other links", () => {
    const stripped = stripExternalPurchaseLinks(payload());
    const more = stripped.sheets.more;
    expect(more?.sections.map((section) => section.id)).toEqual(["support"]);
    expect(more?.sections[0].links.map((link) => link.id)).toEqual(["lookalike", "wiki"]);
  });

  it("does not mutate the input payload", () => {
    const original = payload();
    stripExternalPurchaseLinks(original);
    expect(original.sheets.more?.sections).toHaveLength(2);
    expect(original.sheets.more?.sections[0].links).toHaveLength(4);
  });
});
