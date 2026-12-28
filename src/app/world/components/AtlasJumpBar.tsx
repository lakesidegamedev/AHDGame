"use client";

import { useMemo, useState } from "react";

export interface AtlasJumpOption {
  id: string;
  label: string;
  /** [lon, lat] centroid used to rotate the globe to center this nation. */
  lonLat: [number, number];
  isPlayer: boolean;
  isAtWar: boolean;
}

export interface AtlasRegionPreset {
  id: string;
  label: string;
  rotation: [number, number, number];
  zoom: number;
}

export const ATLAS_REGIONS: readonly AtlasRegionPreset[] = [
  { id: "world", label: "World", rotation: [0, -15, 0], zoom: 1 },
  { id: "americas", label: "Americas", rotation: [88, -12, 0], zoom: 1.4 },
  { id: "europe", label: "Europe", rotation: [-14, -50, 0], zoom: 2.6 },
  { id: "mena", label: "MENA", rotation: [-42, -26, 0], zoom: 2.2 },
  { id: "africa", label: "Africa", rotation: [-20, 2, 0], zoom: 1.65 },
  { id: "asia", label: "Asia", rotation: [-102, -32, 0], zoom: 1.7 },
  { id: "oceania", label: "Oceania", rotation: [-140, 24, 0], zoom: 1.95 },
];

interface AtlasJumpBarProps {
  options: AtlasJumpOption[];
  onFocusRegion: (region: AtlasRegionPreset) => void;
  onFocusNation: (option: AtlasJumpOption) => void;
}

/**
 * Compact top-left navigation bar for the /world globe atlas: one-click region
 * framing plus searchable jump-to-nation with player/war status dots.
 */
export default function AtlasJumpBar({
  options,
  onFocusRegion,
  onFocusNation,
}: AtlasJumpBarProps) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    const sorted = [...options].sort((a, b) => {
      if (a.isPlayer !== b.isPlayer) return a.isPlayer ? -1 : 1;
      if (a.isAtWar !== b.isAtWar) return a.isAtWar ? -1 : 1;
      return a.label.localeCompare(b.label);
    });
    if (!q) return sorted.slice(0, 12);
    return sorted.filter((opt) => opt.label.toLowerCase().includes(q)).slice(0, 12);
  }, [options, query]);

  const stop = (e: React.MouseEvent | React.TouchEvent) => {
    e.stopPropagation();
  };

  return (
    <div
      className="absolute top-3 left-3 right-28 z-10 flex flex-wrap items-center gap-1.5 pointer-events-none"
      onMouseDown={stop}
      onTouchStart={stop}
    >
      <div className="relative pointer-events-auto">
        <input
          type="search"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => {
            window.setTimeout(() => setOpen(false), 140);
          }}
          placeholder="Jump to nation…"
          aria-label="Jump to nation on globe"
          className="h-8 w-40 sm:w-48 rounded-lg border border-card-border bg-card/95 px-2.5 text-caption text-foreground placeholder:text-muted shadow-sm backdrop-blur-sm focus:border-primary focus:outline-none"
        />
        {open && matches.length > 0 && (
          <ul
            role="listbox"
            className="absolute left-0 top-9 z-20 max-h-60 w-56 overflow-y-auto rounded-lg border border-card-border bg-card p-1 shadow-lg"
          >
            {matches.map((opt) => (
              <li key={opt.id}>
                <button
                  type="button"
                  role="option"
                  aria-selected={false}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    onFocusNation(opt);
                    setQuery("");
                    setOpen(false);
                  }}
                  className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-caption text-foreground hover:bg-card-elevated"
                >
                  <span className="truncate">{opt.label}</span>
                  <span className="flex shrink-0 items-center gap-1">
                    {opt.isPlayer && (
                      <span
                        className="h-2 w-2 rounded-full bg-amber-400"
                        title="Player nation"
                      />
                    )}
                    {opt.isAtWar && (
                      <span className="h-2 w-2 rounded-full bg-red-500" title="At war" />
                    )}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="hidden md:flex items-center gap-1 rounded-lg border border-card-border bg-card/90 p-0.5 shadow-sm backdrop-blur-sm pointer-events-auto">
        {ATLAS_REGIONS.map((region) => (
          <button
            key={region.id}
            type="button"
            onClick={() => onFocusRegion(region)}
            className="rounded-md px-2 py-1 text-caption font-medium text-muted hover:bg-card-elevated hover:text-foreground transition-colors"
          >
            {region.label}
          </button>
        ))}
      </div>
    </div>
  );
}
