import {
  SPRITE_PALETTE,
  ACHIEVEMENT_SPRITES_PRIMARY,
  type PixelRectRun,
  type SpriteGrid,
} from "./achievementSpritesPrimary";
import { ACHIEVEMENT_SPRITES_SECONDARY } from "./achievementSpritesSecondary";

export { SPRITE_PALETTE, type PixelRectRun, type SpriteGrid };

/** Combined 16x16 custom 8-bit pixel logos keyed by icon name. */
export const ACHIEVEMENT_SPRITES = {
  ...ACHIEVEMENT_SPRITES_PRIMARY,
  ...ACHIEVEMENT_SPRITES_SECONDARY,
} as const satisfies Record<string, SpriteGrid>;

export type AchievementSpriteKey = keyof typeof ACHIEVEMENT_SPRITES;

/** Convert a 16x16 sprite grid into merged horizontal SVG rect runs. */
export function spriteToRuns(grid: SpriteGrid): PixelRectRun[] {
  const runs: PixelRectRun[] = [];
  for (let y = 0; y < grid.length; y++) {
    const row = grid[y] ?? "";
    let x = 0;
    while (x < row.length) {
      const ch = row[x]!;
      const fill = SPRITE_PALETTE[ch];
      if (!fill) {
        x++;
        continue;
      }
      let end = x + 1;
      while (end < row.length && row[end] === ch) {
        end++;
      }
      runs.push({ x, y, w: end - x, fill });
      x = end;
    }
  }
  return runs;
}

const RUNS_CACHE = new Map<string, PixelRectRun[]>();

export function getSpriteRuns(key: string): PixelRectRun[] | null {
  const cached = RUNS_CACHE.get(key);
  if (cached) return cached;
  if (!(key in ACHIEVEMENT_SPRITES)) return null;
  const grid = ACHIEVEMENT_SPRITES[key as AchievementSpriteKey];
  const runs = spriteToRuns(grid);
  RUNS_CACHE.set(key, runs);
  return runs;
}
