/**
 * Who holds this market, at a glance.
 *
 * The ring answers one question: how much of this sector is yours. Player-owned
 * corps keep saturated, stable colours; the NPP field folds into a single muted
 * arc behind them. Per-NPP detail lives in the list beside it, the right home
 * for many near-equal values.
 */

import { playerSlotColor, NPP_ARC_COLOR } from "../lib/marketColors";

interface MarketPieCompetitor {
  corporationId?: string;
  corporationName: string;
  brandColor?: string;
  marketShare: number;
  isNpp?: boolean;
}

interface MarketPieProps {
  myShare: number;
  myColor: string;
  competitors: MarketPieCompetitor[];
  size?: number;
  isOwner?: boolean;
  ownerName?: string;
}

export default function MarketPie({
  myShare,
  myColor,
  competitors,
  size = 120,
  isOwner = true,
  ownerName,
}: MarketPieProps) {
  const ownerLabel = isOwner ? "You" : (ownerName ?? "Company");
  const shareCaption = isOwner ? "your share" : "company share";
  const shareAriaPrefix = isOwner ? "Your share" : `${ownerLabel} share`;
  const radius = Math.round(size * 0.4);
  const cx = size / 2;
  const cy = size / 2;
  const strokeWidth = Math.round(size * 0.2);
  const circumference = 2 * Math.PI * radius;

  const playerRivals = competitors.filter((c) => !c.isNpp && c.marketShare > 0);
  const nppRivals = competitors.filter((c) => c.isNpp && c.marketShare > 0);
  const nppShare = nppRivals.reduce((sum, c) => sum + c.marketShare, 0);

  // Viewer first, then the other players, then the NPP field as one arc. Order is
  // the reading order of the list beside it, so a slice and its row line up.
  const segments: { percent: number; color: string; label: string; muted?: boolean }[] = [
    { percent: myShare, color: myColor, label: ownerLabel },
  ];
  playerRivals.forEach((comp, i) => {
    segments.push({
      // Colour follows the ENTITY: a corp's own brand colour when it has one, and
      // otherwise a fixed slot keyed off its id, so the same company keeps the
      // same colour when a rival leaves the sector. Never the loop index.
      percent: comp.marketShare,
      color: comp.brandColor || playerSlotColor(comp.corporationId ?? comp.corporationName, i),
      label: comp.corporationName,
    });
  });
  if (nppShare > 0) {
    segments.push({
      percent: nppShare,
      color: NPP_ARC_COLOR,
      label:
        nppRivals.length === 1
          ? `${nppRivals[0].corporationName} (NPP)`
          : `NPP field (${nppRivals.length} corps)`,
      muted: true,
    });
  }

  // A 2px gap of surface between fills, so neighbouring arcs read as separate
  // marks rather than one continuous band. Taken out of each arc's own length,
  // never added, or the ring would over-run 100%. Skipped when a segment is too
  // small to survive losing it.
  const GAP_PX = 2;
  const drawn = segments.map((seg) => {
    const full = (seg.percent / 100) * circumference;
    return { ...seg, full, dash: full > GAP_PX * 2 ? full - GAP_PX : full };
  });

  let offset = 0;

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      role="img"
      aria-label={
        nppShare > 0
          ? `${shareAriaPrefix} ${myShare.toFixed(1)} percent. The NPP field holds ${nppShare.toFixed(1)} percent across ${nppRivals.length} corporations.`
          : `${shareAriaPrefix} ${myShare.toFixed(1)} percent.`
      }
    >
      {drawn.map((seg, i) => {
        const dashOffset = -offset;
        offset += seg.full;
        return (
          <circle
            key={`${seg.label}-${i}`}
            cx={cx}
            cy={cy}
            r={radius}
            fill="none"
            stroke={seg.color}
            strokeWidth={strokeWidth}
            strokeDasharray={`${seg.dash} ${circumference - seg.dash}`}
            strokeDashoffset={dashOffset}
            transform={`rotate(-90 ${cx} ${cy})`}
            opacity={seg.muted ? 0.55 : 1}
          >
            <title>{`${seg.label}: ${seg.percent.toFixed(1)}%`}</title>
          </circle>
        );
      })}
      <text
        x={cx}
        y={cy - 4}
        textAnchor="middle"
        className="fill-foreground text-body font-bold"
        fontSize="14"
      >
        {myShare.toFixed(1)}%
      </text>
      <text x={cx} y={cy + 10} textAnchor="middle" className="fill-muted text-body-sm" fontSize="9">
        {shareCaption}
      </text>
    </svg>
  );
}
