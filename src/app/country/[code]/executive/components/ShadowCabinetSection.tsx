"use client";

import { InlineError } from "@/components/ui/InlineError";
import { apiErrorText } from "@/lib/errors/catalog";
import { useState } from "react";
import Link from "next/link";
import { Avatar } from "@/components/Avatar";
import { PartyChip } from "@/app/congress/components/CongressShared";
import { SectionLabel } from "@/components/ui/SectionLabel";
import type { CountryId } from "@/lib/constants/countriesCore";

interface ShadowCabinetPosition {
  id: string;
  name: string;
}

interface ShadowAppointeeView {
  characterId: string;
  characterName: string;
  href?: string;
  avatarUrl?: string | null;
  borderKey?: string | null;
  tintColor?: string | null;
}

interface EligibleCharacterView {
  _id: string;
  name: string;
  partyName?: string;
}

interface ShadowCabinetSectionProps {
  countryCode: string;
  countryId?: CountryId;
  positions: ShadowCabinetPosition[];
  /** positionId -> current shadow appointee. */
  appointees: Record<string, ShadowAppointeeView>;
  oppositionLeaderName: string | null;
  oppositionLeaderHref?: string | null;
  oppositionLeaderAvatarUrl?: string | null;
  oppositionLeaderBorderKey?: string | null;
  oppositionLeaderTintColor?: string | null;
  oppositionPartyName: string | null;
  oppositionPartyId?: string | null;
  oppositionPartyColor?: string | null;
  oppositionPartyLogoUrl?: string | null;
  /** Only the resolved Leader of the Opposition sees appoint / clear controls. */
  viewerIsOppositionLeader: boolean;
  /** Candidate pool — supplied only when the viewer is the Opposition Leader. */
  eligibleCharacters: EligibleCharacterView[];
}

/**
 * Shadow Cabinet (player suggestion #52) — the Leader of the Opposition names
 * characters to shadow versions of the country's cabinet posts. Display and
 * roleplay only; no mechanical effect. Appoint / clear controls render only for
 * the resolved Opposition Leader; everyone else sees the read-only roster.
 */
export function ShadowCabinetSection({
  countryCode,
  countryId,
  positions,
  appointees,
  oppositionLeaderName,
  oppositionLeaderHref,
  oppositionLeaderAvatarUrl,
  oppositionLeaderBorderKey,
  oppositionLeaderTintColor,
  oppositionPartyName,
  oppositionPartyId,
  oppositionPartyColor,
  oppositionPartyLogoUrl,
  viewerIsOppositionLeader,
  eligibleCharacters,
}: ShadowCabinetSectionProps) {
  const [selected, setSelected] = useState<Record<string, string>>({});
  const [busyPositionId, setBusyPositionId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const filledCount = Object.keys(appointees).length;

  // Characters already holding a shadow post cannot be picked for another.
  const takenCharacterIds = new Set(Object.values(appointees).map((a) => a.characterId));

  async function submit(
    method: "POST" | "DELETE",
    positionId: string,
    body: Record<string, string>
  ) {
    setBusyPositionId(positionId);
    setError(null);
    try {
      const res = await fetch(`/api/country/${countryCode}/executive/shadow-cabinet`, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(apiErrorText(data, "Something went wrong. Please try again."));
        setBusyPositionId(null);
        return;
      }
      window.location.reload();
    } catch {
      setError("Network error. Please try again.");
      setBusyPositionId(null);
    }
  }

  return (
    <section className="rounded-2xl border border-card-border bg-card p-6 shadow-card">
      <SectionLabel>Shadow cabinet</SectionLabel>
      <div className="-mt-2 mb-4 flex flex-wrap items-center gap-x-2 gap-y-1.5 text-body-sm text-muted">
        {oppositionLeaderName ? (
          <span className="inline-flex flex-wrap items-center gap-1.5">
            <span>Named by</span>
            {oppositionLeaderHref ? (
              <Link
                href={oppositionLeaderHref}
                className="inline-flex items-center gap-1.5 font-semibold text-foreground hover:text-primary hover:underline"
              >
                <Avatar
                  url={oppositionLeaderAvatarUrl}
                  name={oppositionLeaderName}
                  size="h-5 w-5"
                  borderKey={oppositionLeaderBorderKey}
                  tintColor={oppositionLeaderTintColor}
                  initialClassName="text-body-sm"
                />
                <span>{oppositionLeaderName}</span>
              </Link>
            ) : (
              <span className="inline-flex items-center gap-1.5 font-semibold text-foreground">
                <Avatar
                  url={oppositionLeaderAvatarUrl}
                  name={oppositionLeaderName}
                  size="h-5 w-5"
                  borderKey={oppositionLeaderBorderKey}
                  tintColor={oppositionLeaderTintColor}
                  initialClassName="text-body-sm"
                />
                <span>{oppositionLeaderName}</span>
              </span>
            )}
            <span>· Leader of the Opposition</span>
            {oppositionPartyName && oppositionPartyId && countryId ? (
              <PartyChip
                partyName={oppositionPartyName}
                partyColor={oppositionPartyColor ?? "#888888"}
                partyId={oppositionPartyId}
                countryId={countryId}
                logoUrl={oppositionPartyLogoUrl}
              />
            ) : oppositionPartyName ? (
              <span>({oppositionPartyName})</span>
            ) : null}
          </span>
        ) : null}
        <span>
          {filledCount} of {positions.length} posts shadowed · ceremonial roster
        </span>
      </div>

      <InlineError error={error} className="mb-3 text-body-sm text-error" />

      <ul className="space-y-2">
        {/* Everyone but the opposition leader sees the filled posts as rows and
            the vacant ones named on one line: sixteen rows reading "Vacant" told
            a reader nothing. The leader keeps a row per post to appoint into. */}
        {(viewerIsOppositionLeader
          ? positions
          : positions.filter((position) => appointees[position.id])
        ).map((position) => {
          const appointee = appointees[position.id];
          const isBusy = busyPositionId === position.id;
          const selectableCharacters = eligibleCharacters.filter(
            (c) => !takenCharacterIds.has(c._id)
          );

          return (
            <li
              key={position.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-card-elevated px-4 py-3"
            >
              <div className="min-w-0">
                <p className="text-body-sm font-medium text-muted">Shadow {position.name}</p>
                {appointee ? (
                  <Link
                    href={appointee.href ?? `/character/${appointee.characterId}`}
                    className="mt-1 inline-flex items-center gap-2 text-body-sm font-semibold text-foreground hover:text-primary hover:underline"
                  >
                    <Avatar
                      url={appointee.avatarUrl}
                      name={appointee.characterName}
                      size="h-6 w-6"
                      borderKey={appointee.borderKey}
                      tintColor={appointee.tintColor}
                      initialClassName="text-body-sm"
                    />
                    <span className="truncate">{appointee.characterName}</span>
                  </Link>
                ) : (
                  <p className="text-body-sm italic text-muted">Vacant</p>
                )}
              </div>

              {viewerIsOppositionLeader && (
                <div className="flex shrink-0 items-center gap-2">
                  {appointee ? (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => submit("DELETE", position.id, { positionId: position.id })}
                      className="rounded-lg border border-card-border px-3 py-1.5 text-body-sm text-muted transition-colors hover:text-foreground disabled:opacity-50"
                    >
                      {isBusy ? "Clearing…" : "Clear"}
                    </button>
                  ) : (
                    <>
                      <select
                        aria-label={`Select member for ${position.name}`}
                        value={selected[position.id] ?? ""}
                        disabled={isBusy || selectableCharacters.length === 0}
                        onChange={(e) =>
                          setSelected((prev) => ({ ...prev, [position.id]: e.target.value }))
                        }
                        className="max-w-[14rem] rounded-lg border border-card-border bg-background px-3 py-1.5 text-body-sm text-foreground focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary disabled:opacity-50"
                      >
                        <option value="">
                          {selectableCharacters.length === 0
                            ? "No eligible members"
                            : "Select member…"}
                        </option>
                        {selectableCharacters.map((c) => (
                          <option key={c._id} value={c._id}>
                            {c.name}
                            {c.partyName ? ` — ${c.partyName}` : ""}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        disabled={isBusy || !selected[position.id]}
                        onClick={() =>
                          submit("POST", position.id, {
                            positionId: position.id,
                            characterId: selected[position.id]!,
                          })
                        }
                        className="rounded-lg bg-primary px-3 py-1.5 text-body-sm font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:bg-card-border disabled:text-muted disabled:hover:bg-card-border"
                      >
                        {isBusy ? "Appointing…" : "Appoint"}
                      </button>
                    </>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {!viewerIsOppositionLeader && filledCount < positions.length && (
        <p className="mt-3 text-body-sm text-muted">
          <span className="font-medium text-foreground">Vacant: </span>
          {positions
            .filter((position) => !appointees[position.id])
            .map((position) => position.name.replace(/^Minister (of|for) /, ""))
            .join(", ")}
        </p>
      )}
    </section>
  );
}
