import { PartyLogo } from "@/components/PartyLogo";
import {
  ALIGNMENT_META,
  alignmentBand,
  compassDistance,
  type CompassPoint,
} from "@/lib/registration/alignment";
import type { CompassParty } from "./CompassPicker";

interface CompassLegendProps {
  position: CompassPoint;
  parties: CompassParty[];
  electorate?: (CompassPoint & { label: string }) | null;
  /** Kept optional for caller compatibility; no fallback row is shown when electorate is omitted. */
  regionNoun?: string;
}

/**
 * Reads the plot back in words: every marker, how far it sits from the
 * candidate, and what that distance means. This carries the identity of each
 * party, which is why the plot itself stays uncaptioned.
 */
export function CompassLegend({ position, parties, electorate }: CompassLegendProps) {
  const rows = parties
    .map((party) => ({
      key: party.id,
      color: party.color,
      countryId: party.countryId,
      logoUrl: party.logoUrl,
      abbreviation: party.abbreviation,
      name: party.name,
      distance: compassDistance(position, party),
    }))
    .sort((a, b) => a.distance - b.distance);

  return (
    <div className="border-t border-card-border pt-3">
      <p className="font-mono text-body-sm font-semibold tracking-[0.04em] text-foreground">
        Party alignment
      </p>
      <p className="mb-2 text-body-sm text-muted">
        Closer parties share more of your views, making their primaries and endorsements easier to
        win.
      </p>
      <ul className="space-y-1.5">
        {electorate && (
          <li className="flex items-center gap-2">
            <span
              aria-hidden
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-foreground/70"
            >
              <span className="h-2 w-2 rounded-full bg-foreground" />
            </span>
            <span className="min-w-0 flex-1 truncate text-body-sm">{electorate.label}</span>
            <DistanceChip distance={compassDistance(position, electorate)} />
          </li>
        )}

        {rows.map((row) => (
          <li key={row.key} className="flex items-center gap-2">
            <span
              aria-hidden
              className="flex h-6 w-6 shrink-0 items-center justify-center overflow-hidden rounded-full border bg-card"
              style={{ borderColor: row.color }}
            >
              <PartyLogo
                partyId={row.key}
                partyColor={row.color}
                countryId={row.countryId}
                logoUrl={row.logoUrl}
                size="h-4 w-4"
              />
            </span>
            <span className="min-w-0 flex-1 truncate text-body-sm">
              <span className="font-mono font-semibold">{row.abbreviation}</span>{" "}
              <span className="text-muted">{row.name}</span>
            </span>
            <DistanceChip distance={row.distance} />
          </li>
        ))}
      </ul>
    </div>
  );
}

function DistanceChip({ distance }: { distance: number }) {
  const meta = ALIGNMENT_META[alignmentBand(distance)];
  return (
    <span
      className={`shrink-0 rounded border px-1.5 py-0.5 font-mono text-body-sm font-semibold ${meta.toneClass}`}
      title={meta.label}
    >
      {distance.toFixed(1)} · {meta.label}
    </span>
  );
}
