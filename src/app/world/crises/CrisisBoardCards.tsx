"use client";

import { useState } from "react";
import Link from "next/link";
import { ChevronDown } from "lucide-react";
import { CountryFlag } from "@/components/CountryFlag";
import { CrisisV2Strip } from "@/components/crises/CrisisV2Strip";
import {
  BAND_ROW_CLASS,
  CrisisEffectChip,
  CrisisThumb,
  SeverityTag,
} from "@/components/crises/CrisisRowParts";
import { useCountryDisplayName } from "@/contexts/RegisteredCountriesContext";
import type { CountryId } from "@/lib/constants/countriesCore";
import { countryUrl } from "@/lib/urls";
import { crisisImageUrl } from "@/lib/crises/crisisImages";
import type { BoardCrisis } from "@/lib/crises/queries/crisisBoard";
import { crisisPlaceLabel } from "@/lib/crises/rules/crisisRow";
import { STAGE_LABEL } from "@/lib/crises/v2/ledgerView";
import {
  KIND_COLOR,
  KIND_LABEL,
  REASON_LABEL,
  formatDeadline,
  formatTurnsLeft,
} from "./crisisBoardStyle";

export function stageText(crisis: BoardCrisis): string {
  if (crisis.bulletin) return "News update";
  if (crisis.status === "resolved") return `Resolved, began turn ${crisis.startTurn}`;
  return crisis.v2 ? STAGE_LABEL[crisis.v2.stage] : "Ongoing";
}

function whoCanRespondText(crisis: BoardCrisis): string {
  if (crisis.viewerCanAct) return "You can respond now.";
  if (crisis.status === "resolved") return "This crisis is over.";
  if (crisis.bulletin)
    return "This update records a development. It has no direct crisis effects or response.";
  if (crisis.responseClosed)
    return "The response window has closed. The event stays listed until its scheduled end.";
  if (crisis.whoCanAct) return `Waiting on a response from: ${crisis.whoCanAct}.`;
  const roles = crisis.v2?.responders.map((r) => r.role) ?? [];
  if (roles.length > 0) {
    return `No response for you. Can be answered by: ${roles.join(", ")}.`;
  }
  return "Nobody can respond directly. It runs its course.";
}

export function BoardCard({
  crisis,
  selected,
  regionNames,
  onPulled,
}: {
  crisis: BoardCrisis;
  selected: boolean;
  regionNames: Record<string, string>;
  onPulled?: () => void;
}) {
  // Collapsed until clicked; picking the crisis on the map opens it.
  const [toggled, setToggled] = useState<boolean | null>(null);
  const open = toggled ?? selected;
  const countryName = useCountryDisplayName();

  const resolved = crisis.status === "resolved";
  const deadline = formatDeadline(crisis.decisionDeadline);
  const place = crisisPlaceLabel(crisis, {
    country: (id) => countryName(id as CountryId),
    region: (id) => regionNames[id] ?? id,
  });
  const band = resolved || crisis.bulletin ? "low" : crisis.severity;

  return (
    <div
      id={`crisis-${crisis.id}`}
      className={`ahd-cv-auto overflow-hidden rounded-xl border bg-card text-body shadow-card ${BAND_ROW_CLASS[band]} ${
        selected ? "border-primary" : "border-card-border"
      } ${resolved ? "opacity-70" : ""}`}
    >
      <div className="flex flex-col gap-2 p-2.5 sm:flex-row sm:items-center sm:gap-3">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setToggled(!open)}
          className="flex min-w-0 flex-1 items-center gap-3 rounded-lg text-left transition-colors hover:bg-card-elevated/50"
        >
          <CrisisThumb
            src={crisisImageUrl(
              { name: crisis.name, templateKey: crisis.templateKey, kind: crisis.kind },
              320
            )}
            className="h-10 w-12 sm:h-11 sm:w-16"
          />
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span className="font-semibold leading-snug text-foreground sm:truncate">
                {crisis.name}
              </span>
              {crisis.viewerCanAct && !resolved && (
                <span className="rounded-full bg-success/15 px-2 py-0.5 text-body-sm font-semibold text-success">
                  Action needed
                </span>
              )}
              {crisis.viewerCanAct && deadline && !resolved && (
                <span className="font-mono text-body-sm font-medium text-warning">{deadline}</span>
              )}
            </span>
            <span className="block truncate text-body-sm text-muted">
              {place} · {stageText(crisis)}
            </span>
          </span>
          {!resolved && !crisis.bulletin && crisis.kind === "opportunity" && (
            <span className="shrink-0 rounded-full border border-success/30 bg-success/10 px-2.5 py-0.5 text-body-sm font-medium text-success">
              Opportunity
            </span>
          )}
          {!resolved && !crisis.bulletin && crisis.kind !== "opportunity" && (
            <SeverityTag band={crisis.severity} score={crisis.severityScore} />
          )}
          <ChevronDown
            className={`h-4 w-4 shrink-0 text-muted transition-transform ${open ? "rotate-180" : ""}`}
            aria-hidden
          />
        </button>
        {crisis.viewerCanAct && !resolved && (
          <Link
            href={crisis.href}
            className="shrink-0 rounded-lg bg-primary px-3 py-1.5 text-center text-body-sm font-semibold text-primary-foreground transition-opacity hover:opacity-90"
          >
            Respond
          </Link>
        )}
      </div>

      {open && (
        <div className="space-y-3 border-t border-card-border p-3.5">
          <div className="flex flex-wrap items-center gap-2 text-body-sm text-muted">
            <span
              className="h-2 w-2 shrink-0 rounded-full"
              style={{ background: KIND_COLOR[crisis.kind] }}
            />
            <span>{KIND_LABEL[crisis.kind]}</span>
            <span>·</span>
            <span>{resolved ? "Resolved" : formatTurnsLeft(crisis.turnsLeft)}</span>
            {deadline && !resolved && <span className="text-warning">{deadline}</span>}
          </div>

          {crisis.countryIds.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {crisis.countryIds.slice(0, 6).map((code) => (
                <Link
                  key={code}
                  href={countryUrl(code)}
                  className="inline-flex items-center gap-1.5 rounded-full border border-card-border bg-card-elevated px-2 py-0.5 text-body-sm font-medium text-foreground transition-colors hover:border-primary/40 hover:text-primary"
                >
                  <CountryFlag country={code as CountryId} size="sm" />
                  <span>{countryName(code as CountryId)}</span>
                </Link>
              ))}
              {crisis.countryIds.length > 6 && (
                <span className="text-body-sm text-muted">
                  +{crisis.countryIds.length - 6} more
                </span>
              )}
            </div>
          )}

          <p className="text-body text-foreground">{crisis.description}</p>

          {crisis.effects.length > 0 && (
            <div>
              <h3 className="mb-1 text-body-lg font-semibold text-muted">What it does</h3>
              <div className="flex flex-wrap gap-1.5">
                {crisis.effects.map((effect, i) => (
                  <CrisisEffectChip key={i} effect={effect} />
                ))}
              </div>
            </div>
          )}

          {crisis.v2 && !resolved && !crisis.bulletin && (
            <CrisisV2Strip crisisId={crisis.id} v2={crisis.v2} onPulled={onPulled} />
          )}

          <p className="text-body-sm text-muted">{whoCanRespondText(crisis)}</p>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-body-sm text-muted">
            {crisis.exposure
              .filter((r) => r !== "office")
              .map((r) => (
                <span key={r} className="rounded border border-card-border px-1.5 py-px">
                  {REASON_LABEL[r]}
                </span>
              ))}
            <Link
              href={crisis.href}
              className={`ml-auto rounded-md px-2.5 py-1 font-medium ${
                crisis.viewerCanAct
                  ? "bg-primary text-primary-foreground hover:opacity-90"
                  : "border border-card-border text-foreground hover:border-foreground/30"
              }`}
            >
              {crisis.viewerCanAct ? "Respond" : "Full details"}
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}

export function RegionalGroupCard({
  rows,
  selectedId,
  regionNames,
  onPulled,
}: {
  rows: BoardCrisis[];
  selectedId: string | null;
  regionNames: Record<string, string>;
  onPulled?: () => void;
}) {
  const hasSelected = rows.some((r) => r.id === selectedId);
  const [toggled, setToggled] = useState<boolean | null>(null);
  const open = toggled ?? hasSelected;
  const lead = rows[0]!;
  const countryCodes = [...new Set(rows.flatMap((r) => r.countryIds))];
  const countryPreview =
    countryCodes.length <= 4
      ? countryCodes.join(", ")
      : `${countryCodes.slice(0, 4).join(", ")} +${countryCodes.length - 4}`;
  const actionableCount = rows.filter((r) => r.viewerCanAct).length;

  return (
    <div className="overflow-hidden rounded-xl border border-card-border bg-card text-body shadow-card">
      <div className="flex flex-col gap-2 p-2.5 sm:flex-row sm:items-center sm:gap-3">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setToggled(!open)}
          className="flex min-w-0 flex-1 items-center gap-3 rounded-lg text-left transition-colors hover:bg-card-elevated/50"
        >
          <span className="min-w-0 flex-1">
            <span className="block font-semibold leading-snug text-foreground sm:truncate">
              {lead.name} ({rows.length} regions)
            </span>
            <span className="block truncate text-body-sm text-muted">
              {countryPreview} · Click to inspect individual regions
            </span>
          </span>
          {actionableCount > 0 && (
            <span className="hidden shrink-0 rounded-full bg-success/15 px-2 py-0.5 text-body-sm font-semibold text-success sm:inline">
              {actionableCount} actionable
            </span>
          )}
          <SeverityTag band={lead.severity} score={lead.severityScore} />
          <ChevronDown
            className={`h-4 w-4 shrink-0 text-muted transition-transform ${open ? "rotate-180" : ""}`}
            aria-hidden
          />
        </button>
      </div>
      {countryCodes.length > 0 && !open && (
        <div className="flex flex-wrap gap-1.5 border-t border-card-border/60 px-2.5 py-2">
          {countryCodes.slice(0, 6).map((code) => (
            <Link
              key={code}
              href={countryUrl(code)}
              className="inline-flex items-center gap-1 rounded-full border border-card-border bg-card-elevated px-2 py-0.5 font-mono text-body-sm font-medium text-foreground hover:border-primary/40 hover:text-primary"
            >
              <CountryFlag country={code as CountryId} size="sm" />
              <span>{code}</span>
            </Link>
          ))}
          {countryCodes.length > 6 && (
            <span className="self-center text-body-sm text-muted">+{countryCodes.length - 6}</span>
          )}
        </div>
      )}
      {open && (
        <div className="grid gap-2 border-t border-card-border bg-background/40 p-2">
          {rows.map((c) => (
            <BoardCard
              key={c.id}
              crisis={c}
              selected={c.id === selectedId}
              regionNames={regionNames}
              onPulled={onPulled}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export function ExposurePanel({
  crises,
  authenticated,
}: {
  crises: BoardCrisis[];
  authenticated: boolean;
}) {
  const touching = crises
    .filter((c) => c.status === "active" && c.exposure.length > 0)
    .sort((a, b) => Number(b.viewerCanAct) - Number(a.viewerCanAct));
  return (
    <aside className="rounded-xl border border-card-border bg-card p-4 shadow-card">
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="text-body font-semibold text-foreground">Your exposure</h2>
        {authenticated && touching.length > 0 && (
          <span className="font-mono text-body-sm text-muted">{touching.length}</span>
        )}
      </div>
      {!authenticated ? (
        <p className="mt-2 text-body-sm text-muted">
          Sign in with a character to see what touches you.
        </p>
      ) : touching.length === 0 ? (
        <p className="mt-2 text-body-sm text-muted">
          No active crisis touches your country, state, corporations, holdings or office.
        </p>
      ) : (
        <ul className="mt-3 space-y-2.5">
          {touching.map((c) => {
            const deadline = formatDeadline(c.decisionDeadline);
            return (
              <li
                key={c.id}
                className={`rounded-lg border p-3 text-body-sm ${
                  c.viewerCanAct
                    ? "border-card-border border-l-4 border-l-success bg-success/5"
                    : "border-card-border bg-card-elevated/40"
                }`}
              >
                <Link
                  href={c.href}
                  className="font-semibold text-foreground hover:text-primary hover:underline"
                >
                  {c.name}
                </Link>
                {c.countryIds.length > 0 && (
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {c.countryIds.slice(0, 3).map((code) => (
                      <Link
                        key={code}
                        href={countryUrl(code)}
                        className="inline-flex items-center gap-1 rounded-full border border-card-border bg-card px-1.5 py-px font-mono text-body-sm text-foreground hover:border-primary/40 hover:text-primary"
                      >
                        <CountryFlag country={code as CountryId} size="sm" />
                        <span>{code}</span>
                      </Link>
                    ))}
                  </div>
                )}
                <div className="mt-1.5 text-muted">
                  {c.exposure.map((r) => REASON_LABEL[r]).join(", ")}
                </div>
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    {c.viewerCanAct ? (
                      <>
                        <span className="font-semibold text-success">Action available</span>
                        {deadline && <span className="font-mono text-warning">{deadline}</span>}
                      </>
                    ) : (
                      <span className="text-muted">Waiting / no action</span>
                    )}
                    <span className="text-muted">{formatTurnsLeft(c.turnsLeft)}</span>
                  </div>
                  <Link
                    href={c.href}
                    className={`ml-auto shrink-0 rounded-md px-2.5 py-1 font-semibold ${
                      c.viewerCanAct
                        ? "bg-primary text-primary-foreground hover:opacity-90"
                        : "border border-card-border text-foreground hover:border-foreground/30"
                    }`}
                  >
                    {c.viewerCanAct ? "Respond" : "Details"}
                  </Link>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </aside>
  );
}
