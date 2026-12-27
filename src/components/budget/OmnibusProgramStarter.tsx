"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Slider } from "@/components/ui/Slider";
import { PILL_TRACK, pillClass } from "@/components/ui/selectedState";
import { MAX_SUPPLY_PERCENT } from "@/lib/appropriations/rules";
import { scaleLineBonuses } from "@/lib/appropriations/rules/bonuses";
import { appropriationEffectStrength } from "@/lib/appropriations/rules/effectStrength";
import {
  startedProgramStatementLines,
  type OmnibusAvailableProgram,
  type OmnibusProgramStart,
} from "@/lib/appropriations/rules/fiscalPackage";
import { BonusImpactPills, EffectStrengthMeter } from "./BonusImpactPills";
import {
  usesCompactBudgetScale,
} from "./supplyMoneyFormat";
import { useBudgetCurrencyFormat } from "./useBudgetCurrencyFormat";

const field =
  "rounded-lg border border-card-border bg-background px-2.5 py-1 text-body-sm text-foreground focus:border-primary focus:outline-none";

export function OmnibusProgramStarter({
  availablePrograms,
  startedPrograms,
  currencyCode,
  referenceTotal,
  scopeAdjective = "federal",
  shortMeasureNoun = "omnibus",
  canInteract,
  busy,
  onAddProgram,
  onUpdateProgram,
  onRemoveProgram,
}: {
  availablePrograms: readonly OmnibusAvailableProgram[];
  startedPrograms: readonly OmnibusProgramStart[];
  currencyCode: string;
  referenceTotal: number | null;
  scopeAdjective?: string;
  shortMeasureNoun?: string;
  canInteract: boolean;
  busy: boolean;
  onAddProgram: (start: OmnibusProgramStart) => void;
  onUpdateProgram: (
    programId: string,
    patch: Partial<Pick<OmnibusProgramStart, "level" | "percent">>
  ) => void;
  onRemoveProgram: (programId: string) => void;
}) {
  const t = useTranslations("appropriations.programStarter");
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [domainFilter, setDomainFilter] = useState("all");
  const [selectedLevelById, setSelectedLevelById] = useState<Record<string, 1 | 2 | 3 | 4>>({});

  if (availablePrograms.length === 0 && startedPrograms.length === 0) return null;

  const compact = usesCompactBudgetScale(referenceTotal);
  const budgetFmt = useBudgetCurrencyFormat(currencyCode);
  const fmt = (v: number | null | undefined) =>
    budgetFmt.formatCompact(v, { compactScale: compact });
  const fmtSigned = (v: number | null | undefined) =>
    budgetFmt.formatCompact(v, { compactScale: compact, signed: true });
  const exact = (v: number | null | undefined) => budgetFmt.formatFull(v);

  const startedIds = new Set(startedPrograms.map((p) => p.programId));
  const startedLines = startedProgramStatementLines(availablePrograms, startedPrograms);
  const startedYearOneTotal = startedLines.reduce((sum, l) => sum + (l.proposedAnnual ?? 0), 0);
  const programById = new Map(availablePrograms.map((p) => [p.programId, p]));

  const domains = [...new Set(availablePrograms.map((p) => p.domain))].sort();
  const term = search.trim().toLowerCase();
  const filteredCatalog = availablePrograms.filter((prog) => {
    if (startedIds.has(prog.programId)) return false;
    if (domainFilter !== "all" && prog.domain !== domainFilter) return false;
    if (!term) return true;
    return (
      prog.title.toLowerCase().includes(term) ||
      prog.domain.toLowerCase().includes(term) ||
      prog.description.toLowerCase().includes(term)
    );
  });

  return (
    <section
      aria-label={t("sectionAria", { scope: scopeAdjective })}
      className="overflow-hidden rounded-xl border border-card-border bg-card shadow-card"
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        className="flex w-full flex-wrap items-center justify-between gap-3 px-5 py-3 text-left transition-colors hover:bg-card-elevated/35"
      >
        <div className="flex items-center gap-2.5">
          <svg
            aria-hidden
            className={`h-4 w-4 shrink-0 text-muted transition-transform ${open ? "" : "-rotate-90"}`}
            viewBox="0 0 20 20"
            fill="currentColor"
          >
            <path
              fillRule="evenodd"
              d="M5.23 7.21a.75.75 0 011.06.02L10 11.168l3.71-3.938a.75.75 0 111.08 1.04l-4.25 4.5a.75.75 0 01-1.08 0l-4.25-4.5a.75.75 0 01.02-1.06z"
              clipRule="evenodd"
            />
          </svg>
          <span aria-hidden className="h-4 w-[3px] shrink-0 rounded-full bg-success" />
          <h2 className="text-body font-semibold text-foreground">
            {t("heading", { scope: scopeAdjective })}
          </h2>
          <span className="rounded-full bg-card-muted px-2 py-0.5 font-mono text-body-sm text-muted tabular-nums">
            {t("available", { count: availablePrograms.length })}
          </span>
          {startedPrograms.length > 0 && (
            <span className="rounded-full border border-success/40 bg-success/10 px-2 py-0.5 font-mono text-body-sm font-semibold text-success tabular-nums">
              {t("added", { count: startedPrograms.length })}
            </span>
          )}
        </div>

        <div className="flex items-center gap-3 font-mono text-body-sm tabular-nums">
          {startedYearOneTotal > 0 ? (
            <span className="font-semibold text-warning" title={exact(startedYearOneTotal)}>
              {t("perYear", { amount: fmtSigned(startedYearOneTotal) })}
            </span>
          ) : (
            <span className="text-muted">{t("enactHint", { noun: shortMeasureNoun })}</span>
          )}
        </div>
      </button>

      {/* Always show queued newly started programs even if catalog browser is collapsed */}
      {startedPrograms.length > 0 && (
        <div className="divide-y divide-card-border/60 border-t border-card-border bg-success/[0.03]">
          {startedPrograms.map((started) => {
            const def = programById.get(started.programId);
            const syntheticLine = startedLines.find((l) => l.programId === started.programId);
            if (!def || !syntheticLine) return null;
            const pct = started.percent ?? 100;
            const eff = appropriationEffectStrength(pct / 100);
            const scaledBonuses = scaleLineBonuses(syntheticLine);
            return (
              <div
                key={started.programId}
                className="flex flex-wrap items-center justify-between gap-3 px-5 py-2.5"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded border border-success/40 bg-success/10 px-1.5 py-0.5 text-body-sm font-semibold text-success">
                      {t("newBadge")}
                    </span>
                    <span className="text-body-sm font-semibold text-foreground">{def.title}</span>
                    <span className="text-body-sm text-muted">{def.domain}</span>
                  </div>
                  <BonusImpactPills bonuses={scaledBonuses} compact />
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  {canInteract && (
                    <div
                      className={PILL_TRACK}
                      role="group"
                      aria-label={t("tierGroupAria", { title: def.title })}
                    >
                      {def.levels.map((lvl) => (
                        <button
                          key={lvl.level}
                          type="button"
                          disabled={busy}
                          title={t("tierOptionTitle", {
                            name: lvl.name,
                            amount: fmt(lvl.annualCost),
                          })}
                          onClick={() => onUpdateProgram(started.programId, { level: lvl.level })}
                          className={`px-2 py-0.5 font-mono text-body-sm tabular-nums ${pillClass(
                            started.level === lvl.level
                          )}`}
                        >
                          L{lvl.level}
                        </button>
                      ))}
                    </div>
                  )}

                  {canInteract && (
                    <div className="flex w-44 items-center gap-2">
                      <div className="min-w-0 flex-1">
                        <Slider
                          aria-label={t("yearOneSliderAria", { title: def.title })}
                          min={0}
                          max={MAX_SUPPLY_PERCENT}
                          step={5}
                          disabled={busy}
                          value={pct}
                          onChange={(e) =>
                            onUpdateProgram(started.programId, { percent: Number(e.target.value) })
                          }
                        />
                      </div>
                      <span className="w-10 text-right font-mono text-body-sm font-semibold tabular-nums text-foreground">
                        {pct}%
                      </span>
                    </div>
                  )}

                  <EffectStrengthMeter fundingPercent={pct} effectStrength={eff} compact />

                  <div
                    className="w-24 text-right font-mono text-body-sm font-semibold tabular-nums text-warning"
                    title={exact(syntheticLine.proposedAnnual)}
                  >
                    {fmtSigned(syntheticLine.proposedAnnual)}
                  </div>

                  {canInteract && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => onRemoveProgram(started.programId)}
                      className="rounded-lg border border-card-border bg-card px-2 py-1 text-body-sm font-medium text-muted hover:border-error/45 hover:text-error"
                    >
                      {t("remove")}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {open && (
        <div className="border-t border-card-border">
          <div className="flex flex-wrap items-center gap-2.5 border-b border-card-border bg-card-elevated/30 px-5 py-2.5">
            <input
              type="search"
              aria-label={t("searchAria", { scope: scopeAdjective })}
              placeholder={t("searchPlaceholder")}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className={`${field} w-56`}
            />
            <select
              aria-label={t("domainFilterAria")}
              value={domainFilter}
              onChange={(e) => setDomainFilter(e.target.value)}
              className={field}
            >
              <option value="all">
                {t("allDomains", { count: availablePrograms.length - startedPrograms.length })}
              </option>
              {domains.map((dom) => (
                <option key={dom} value={dom}>
                  {dom}
                </option>
              ))}
            </select>
            <span className="ml-auto text-body-sm text-muted tabular-nums">
              {t("showing", { count: filteredCatalog.length })}
            </span>
          </div>

          <div className="max-h-80 divide-y divide-card-border/50 overflow-y-auto">
            {filteredCatalog.length === 0 ? (
              <div className="px-5 py-6 text-center text-body-sm text-muted">
                {t("emptyFilter", { scope: scopeAdjective })}
              </div>
            ) : (
              filteredCatalog.map((prog) => {
                const chosenLevel = selectedLevelById[prog.programId] ?? prog.levels[0]?.level ?? 1;
                const lvlObj = prog.levels.find((l) => l.level === chosenLevel) ?? prog.levels[0];
                return (
                  <div
                    key={prog.programId}
                    className="flex flex-wrap items-center justify-between gap-3 px-5 py-2.5 hover:bg-card-elevated/25"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-body-sm font-medium text-foreground">
                          {prog.title}
                        </span>
                        <span className="text-body-sm text-muted">{prog.domain}</span>
                      </div>
                      {lvlObj && (
                        <p className="mt-0.5 line-clamp-1 text-body-sm text-muted">
                          L{lvlObj.level}: {lvlObj.name}
                        </p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2.5">
                      <div
                        className={PILL_TRACK}
                        role="group"
                        aria-label={t("chooseTierAria", { title: prog.title })}
                      >
                        {prog.levels.map((lvl) => (
                          <button
                            key={lvl.level}
                            type="button"
                            disabled={busy}
                            title={t("tierCostTitle", {
                              name: lvl.name,
                              amount: fmt(lvl.annualCost),
                            })}
                            onClick={() =>
                              setSelectedLevelById((prev) => ({
                                ...prev,
                                [prog.programId]: lvl.level,
                              }))
                            }
                            className={`px-2 py-0.5 font-mono text-body-sm tabular-nums ${pillClass(
                              chosenLevel === lvl.level
                            )}`}
                          >
                            L{lvl.level}
                          </button>
                        ))}
                      </div>

                      <span
                        className="w-24 text-right font-mono text-body-sm font-semibold tabular-nums text-foreground"
                        title={exact(lvlObj?.annualCost)}
                      >
                        {t("perYear", { amount: fmt(lvlObj?.annualCost) })}
                      </span>

                      {canInteract && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            onAddProgram({
                              programId: prog.programId,
                              level: chosenLevel,
                              percent: 100,
                              title: prog.title,
                            })
                          }
                          className="rounded-lg border border-success/45 bg-success/10 px-2.5 py-1 text-body-sm font-semibold text-success hover:bg-success/20"
                        >
                          {t("startButton")}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </section>
  );
}
