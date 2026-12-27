"use client";

import { createContext, useContext, type ReactNode } from "react";
import type { WorldFlagsPayload } from "@/lib/world/loadWorldFlags";

export interface WorldFlagsSeed {
  initialFlags?: WorldFlagsPayload;
  enabled: boolean;
}

const DEFAULT_SEED: WorldFlagsSeed = { enabled: true };

const WorldFlagsSeedContext = createContext<WorldFlagsSeed>(DEFAULT_SEED);

export function WorldFlagsSeedProvider({
  value,
  children,
}: {
  value: WorldFlagsSeed;
  children: ReactNode;
}) {
  return <WorldFlagsSeedContext.Provider value={value}>{children}</WorldFlagsSeedContext.Provider>;
}

export function useWorldFlagsSeed(): WorldFlagsSeed {
  return useContext(WorldFlagsSeedContext);
}
