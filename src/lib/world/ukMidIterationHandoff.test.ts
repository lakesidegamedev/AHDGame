import { describe, expect, it } from "vitest";
import type { Db } from "mongodb";
import { createInMemoryDb } from "@/lib/test-utils/inMemoryDb";
import { assessCountryReadiness } from "./countryReadinessContract";
import { enterCountryForPlayers } from "./playerHandoff";
import { validateCharacterCountrySlot } from "@/lib/auth/rules/characterSlots";

describe("UK mid-iteration handoff in 2027-default", () => {
  it("passes player readiness in 2027-default with zero hard blockers", () => {
    const report = assessCountryReadiness("UK", "2027-default");
    expect(report.autonomous).toBe("ready");
    expect(report.player).toBe("ready");
    expect(report.hardBlockers).toEqual([]);
  });

  it("opens UK for players mid-world without reseeding and unlocks UK for US/CA second profiles", async () => {
    const memory = createInMemoryDb();
    memory.seed("gameState", [{ _id: "current", preset: "2027-default", currentTurn: 855 }]);
    memory.seed("countryGameStates", [
      { _id: "UK", status: "active", enabledForPlayers: false, economyPreview: false },
    ]);

    const result = await enterCountryForPlayers(memory as unknown as Db, "UK", {
      presetId: "2027-default",
    });

    expect(result.countryId).toBe("UK");
    expect(result.presetId).toBe("2027-default");
    expect(result.readiness.player).toBe("ready");
    expect(result.preservedDomains).toContain("economy");
    expect(result.preservedDomains).toContain("government");

    const updated = await memory.collection("countryGameStates").findOne({ _id: "UK" });
    expect(updated).toMatchObject({
      _id: "UK",
      enabledForPlayers: true,
      economyPreview: false,
      status: "active",
    });

    // A US player can now create a second profile in UK, but not a second US character.
    expect(
      validateCharacterCountrySlot({
        isAdmin: false,
        isTestMode: false,
        secondProfileEnabled: true,
        existingCountryIds: ["US"],
        targetCountryId: "UK",
      })
    ).toEqual({ ok: true });
    expect(
      validateCharacterCountrySlot({
        isAdmin: false,
        isTestMode: false,
        secondProfileEnabled: true,
        existingCountryIds: ["US"],
        targetCountryId: "US",
      }).ok
    ).toBe(false);
  });
});
