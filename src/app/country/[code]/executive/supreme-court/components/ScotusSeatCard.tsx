"use client";

import { useState } from "react";
import Image from "next/image";
import { Button } from "@/components/ui";
import { InfoTooltip } from "@/components/InfoTooltip";
import { PartyChip } from "@/app/congress/components/CongressShared";
import { getJusticePortrait, DEFAULT_JUSTICE_AVATAR } from "@/lib/scotus/justiceImages";
import {
  formatDeathChancePercent,
  formatDivergentDeathChance,
  type DivergentDeathChance,
} from "@/lib/scotus/tenure";

export interface SeatCardData {
  seatNumber: number;
  vacant: boolean;
  justiceName: string | null;
  justiceParty: string | null;
  justiceMode: "character" | "npp" | "historical" | null;
  economicLean: number | null;
  socialLean: number | null;
  isDivergent: boolean;
  originalRoster: boolean;
  deathChance: DivergentDeathChance | null;
  vacantSinceTurn?: number | null;
  nominationDeadlineTurn?: number | null;
}

/** [-5, +5] lean scale (shared by characters/parties/justices) → a 0-100% bar position. */
function leanToPercent(lean: number): number {
  return ((Math.max(-5, Math.min(5, lean)) + 5) / 10) * 100;
}

function LeanBar({ label, value }: { label: string; value: number | null }) {
  return (
    <div className="flex items-center gap-2">
      <span className="w-12 shrink-0 text-body-sm font-medium text-muted">{label}</span>
      <div className="relative h-1.5 flex-1 rounded-full bg-card-elevated">
        <span
          aria-hidden="true"
          className="absolute left-1/2 top-1/2 h-2.5 w-px -translate-x-1/2 -translate-y-1/2 bg-card-border"
        />
        {value != null && (
          <span
            className="absolute top-1/2 h-2.5 w-2.5 -translate-y-1/2 -translate-x-1/2 rounded-full bg-primary ring-2 ring-card"
            style={{ left: `${leanToPercent(value)}%` }}
          />
        )}
      </div>
      <span className="w-8 shrink-0 text-right font-mono text-body-sm tabular-nums text-muted">
        {value != null ? value.toFixed(1) : "-"}
      </span>
    </div>
  );
}

/** Circular justice portrait. Uses a mapped public-domain portrait when one
 *  exists, otherwise the inline default motif; falls back to the default on a
 *  load error so a broken external image never leaves an empty frame. */
function JusticePortrait({ name }: { name: string | null }) {
  const mapped = getJusticePortrait(name);
  const [src, setSrc] = useState(mapped ?? DEFAULT_JUSTICE_AVATAR);
  const isDefault = src === DEFAULT_JUSTICE_AVATAR;
  return (
    <div
      className={`relative h-12 w-12 shrink-0 overflow-hidden rounded-full border border-card-border ${
        isDefault
          ? "flex items-center justify-center bg-card-elevated text-muted"
          : "bg-card-elevated"
      }`}
    >
      {isDefault ? (
        // eslint-disable-next-line @next/next/no-img-element -- inline SVG data URI, next/image optimization does not apply
        <img src={DEFAULT_JUSTICE_AVATAR} alt="" aria-hidden className="h-7 w-7" />
      ) : (
        <Image
          src={src}
          alt=""
          fill
          unoptimized
          sizes="48px"
          className="object-cover"
          onError={() => setSrc(DEFAULT_JUSTICE_AVATAR)}
        />
      )}
    </div>
  );
}

/** Plain statement of who can fill a vacant seat and by when. */
export function vacancyNotice(seat: SeatCardData): string {
  if (seat.vacantSinceTurn == null || seat.nominationDeadlineTurn == null)
    return `Seat ${seat.seatNumber} is vacant. The President can nominate a Justice now.`;
  return `Seat ${seat.seatNumber} vacant since turn ${seat.vacantSinceTurn}. The President can nominate until turn ${seat.nominationDeadlineTurn}, after which the Administration files a nominee from the President's party.`;
}

/**
 * One Court seat (#3605). Vacant seats surface a Nominate CTA to the
 * president; occupied seats show the justice's name/party and both ideology
 * leans (economic/social, [-5, +5]) per #3581 story 26/29 — the read model a
 * president consults before nominating and any player can browse.
 */
export function ScotusSeatCard({
  seat,
  partyName,
  partyColor,
  canNominate,
  onNominate,
}: {
  seat: SeatCardData;
  partyName: string | null;
  partyColor: string | null;
  canNominate: boolean;
  onNominate: () => void;
}) {
  return (
    <div
      className={`rounded-xl border p-4 shadow-card ${
        seat.vacant
          ? "border-dashed border-warning/50 bg-warning/5"
          : "border-card-border bg-card"
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <span className="font-mono text-caption font-semibold uppercase tracking-[0.06em] text-muted">
          Seat #{seat.seatNumber}
        </span>
        {seat.vacant ? (
          <span className="rounded-full border border-warning/40 bg-warning/10 px-2 py-0.5 text-caption font-semibold uppercase tracking-wide text-warning">
            Open
          </span>
        ) : (
          seat.isDivergent && (
            <span className="rounded-full border border-warning/40 bg-warning/10 px-2 py-0.5 text-body-sm font-medium text-warning">
              Divergent
            </span>
          )
        )}
      </div>

      {seat.vacant ? (
        <div className="mt-3">
          <p className="text-body italic text-muted">Vacant</p>
          <p className="mt-1 text-body-sm text-muted">{vacancyNotice(seat)}</p>
          {canNominate && (
            <Button variant="secondary" onClick={onNominate} className="mt-3">
              Nominate
            </Button>
          )}
        </div>
      ) : (
        <div className="mt-3 space-y-3">
          <div className="flex items-start gap-3">
            <JusticePortrait name={seat.justiceName} />
            <div className="min-w-0">
              <p className="truncate text-body font-semibold text-foreground">{seat.justiceName}</p>
              {partyName && partyColor && (
                <div className="mt-1">
                  <PartyChip
                    partyName={partyName}
                    partyColor={partyColor}
                    partyId={seat.justiceParty}
                  />
                </div>
              )}
              {seat.originalRoster && (
                <p className="mt-1 text-body-sm italic text-muted">Original roster</p>
              )}
            </div>
          </div>
          {seat.deathChance && (
            <InfoTooltip
              width={260}
              trigger={
                <p className="cursor-help text-body-sm font-medium text-warning">
                  {formatDivergentDeathChance(seat.deathChance, "compact")}
                </p>
              }
            >
              <p className="text-left text-body text-muted">
                After about two years on the bench, a Divergent Justice has a{" "}
                {formatDeathChancePercent()} chance each turn of dying in office. The seat then goes
                vacant for a new nomination.
              </p>
            </InfoTooltip>
          )}
          <div className="space-y-1.5">
            <LeanBar label="Econ" value={seat.economicLean} />
            <LeanBar label="Social" value={seat.socialLean} />
          </div>
        </div>
      )}
    </div>
  );
}
