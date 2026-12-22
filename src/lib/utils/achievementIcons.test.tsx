import { describe, expect, it } from "vitest";
import {
  ACHIEVEMENT_ICONS,
  ACHIEVEMENT_SLUG_SPRITES,
  ACHIEVEMENT_SPRITES,
  resolveAchievementSpriteKey,
} from "./achievementIcons";
import { SPRITE_PALETTE, getSpriteRuns } from "./achievementPixelSprites";
import { ACHIEVEMENT_SEED } from "@/lib/seeds/achievements";

describe("ACHIEVEMENT_ICONS 8-bit sprites", () => {
  it("covers every icon and slug in the seeded catalog", () => {
    const missingIcons = ACHIEVEMENT_SEED.filter(
      (achievement) => !(achievement.icon in ACHIEVEMENT_ICONS)
    ).map((achievement) => `${achievement.slug}:${achievement.icon}`);
    expect(missingIcons).toEqual([]);

    const missingSlugs = ACHIEVEMENT_SEED.filter(
      (achievement) => !(achievement.slug in ACHIEVEMENT_SLUG_SPRITES)
    ).map((achievement) => achievement.slug);
    expect(missingSlugs).toEqual([]);
  });

  it("assigns a distinct custom 8-bit sprite to each seeded achievement", () => {
    const seen = new Map<string, string>();
    const duplicates: string[] = [];
    for (const achievement of ACHIEVEMENT_SEED) {
      const prev = seen.get(achievement.icon);
      if (prev) {
        duplicates.push(`${achievement.icon} shared by ${prev} and ${achievement.slug}`);
      } else {
        seen.set(achievement.icon, achievement.slug);
      }
      expect(achievement.icon in ACHIEVEMENT_SPRITES, achievement.slug).toBe(true);
    }
    expect(duplicates).toEqual([]);
  });

  it("validates every 16x16 sprite grid, palette glyph, and pixel uniqueness", () => {
    const gridSignatures = new Map<string, string>();
    for (const [key, grid] of Object.entries(ACHIEVEMENT_SPRITES)) {
      expect(grid.length, `${key} row count`).toBe(16);
      for (let y = 0; y < grid.length; y++) {
        const row = grid[y]!;
        expect(row.length, `${key} row ${y} width`).toBe(16);
        for (let x = 0; x < row.length; x++) {
          const glyph = row[x]!;
          if (glyph !== ".") {
            expect(glyph in SPRITE_PALETTE, `${key} (${x},${y}) glyph '${glyph}'`).toBe(true);
          }
        }
      }
      const runs = getSpriteRuns(key);
      expect(runs && runs.length > 0, `${key} has non-empty pixels`).toBe(true);

      const signature = grid.join("\n");
      const existing = gridSignatures.get(signature);
      expect(existing, `${key} duplicates pixel layout of ${existing}`).toBeUndefined();
      gridSignatures.set(signature, key);
    }
  });

  it("resolves explicit pixel keys, legacy Lucide icon names, and slugs safely", () => {
    expect(resolveAchievementSpriteKey("pixel_alpha_flask")).toBe("pixel_alpha_flask");
    expect(resolveAchievementSpriteKey("Award", "president")).toBe("pixel_president");
    expect(resolveAchievementSpriteKey("Crown")).toBe("pixel_president");
    expect(resolveAchievementSpriteKey("unknown_icon_key")).toBe("pixel_contest_podium");
  });
});
