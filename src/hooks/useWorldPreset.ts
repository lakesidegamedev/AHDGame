"use client";

import { useWorldFlagsSeed } from "@/contexts/WorldFlagsSeedContext";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";

/**
 * The world's reset preset id (e.g. "2027-default") from the server-seeded flags.
 *
 * Reads the lightweight seed context rather than the live world-flags store, so
 * components that only need the preset do not pull the flag store and its
 * game-event subscription into their client chunk.
 */
export function useWorldPreset(): string {
  const { initialFlags } = useWorldFlagsSeed();
  return initialFlags?.preset ?? DEFAULT_SEED_PRESET;
}
