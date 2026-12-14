"use client";
import { useState, type ReactNode } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { ArrowUpRight } from "lucide-react";
import { CorporationLogo } from "../CorporationLogo";
import { DenseSection, SmallButton, TableScroll, Td, Th } from "../dense/DenseKit";
import { FiguresGrid, type FigureCell } from "../ledger/FiguresGrid";
import { NoticeStrip } from "../ledger/NoticeStrip";
import { formatCount, formatPercent } from "@/lib/ui/numbers";
import type { GroupManagementView, useGroupManagement } from "./useGroupManagement";
import { GroupMandateDrawer, type MandateDrawerTab } from "./GroupMandateDrawer";
import { DarkCheckbox } from "./GroupMandateDrawerPanels";
import {
  formatCeoStyle,
  MANDATE_PRESETS,
  MANDATE_PRESET_KEYS,
  summarizeOperatorGates,
  type MandatePresetKey,
} from "./mandatePresets";

type Props = {
  data: GroupManagementView;
  busy: boolean;
  save: ReturnType<typeof useGroupManagement>["save"];
  onRefresh?: () => Promise<void> | void;
};
type Member = GroupManagementView["members"][number];

function joinWithDots(parts: Array<{ key: string; node: ReactNode }>): ReactNode {
  return parts.map((part, idx) => (
    <span key={part.key} className="inline-flex items-center">
      {idx > 0 && (
        <span className="mx-1.5 text-muted/50" aria-hidden="true">
          ·
        </span>
      )}
      {part.node}
    </span>
  ));
}

export function GroupDirections({ data, busy, save, onRefresh }: Props) {
  const t = useTranslations("corporations.group");
  const members = data.members.filter((m) => !m.isRoot && (data.canManage || m.canEdit));
  const formalizedNppMembers = members.filter(
    (m) => m.operator === "npp" && m.isFormalized !== false
  );
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [drawerState, setDrawerState] = useState<{
    memberId: string;
    tab: MandateDrawerTab;
  } | null>(null);

  const validSelected = selectedIds.filter((id) => formalizedNppMembers.some((m) => m.id === id));
  const allNppSelected =
    formalizedNppMembers.length > 0 && validSelected.length === formalizedNppMembers.length;

  const regionNames = new Map((data.regions ?? []).map((r) => [r.id, r.name]));

  const activeMember = drawerState
    ? (members.find((m) => m.id === drawerState.memberId) ?? null)
    : null;
  const activeIndex = activeMember ? members.findIndex((m) => m.id === activeMember.id) : -1;

  async function applyBulkPreset(preset: MandatePresetKey) {
    if (!validSelected.length) return;
    const ok = await save({
      action: "bulkMandate",
      memberIds: validSelected,
      ...MANDATE_PRESETS[preset],
    });
    if (ok) setSelectedIds([]);
  }

  function toggleAllNpp() {
    if (allNppSelected) setSelectedIds([]);
    else setSelectedIds(formalizedNppMembers.map((m) => m.id));
  }

  function toggleOne(id: string) {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  }

  const nppCount = members.filter((m) => m.operator === "npp").length;
  const playerCount = members.length - nppCount;
  const unformalizedCount = members.filter((m) => m.isFormalized === false).length;
  const activeMandateCount = members.filter((m) => Boolean(m.direction)).length;
  const capexAuthorizedCount = members.filter(
    (m) => m.operator === "npp" && m.direction?.allowInvestment === true
  ).length;
  const capexFrozenCount = members.filter(
    (m) => m.operator === "npp" && m.direction?.allowInvestment === false
  ).length;
  const payReviewCount = members.filter(
    (m) => m.operator === "npp" && Boolean(m.ceoPay?.demand)
  ).length;
  const pendingPlayerCount = members.filter(
    (m) => m.operator !== "npp" && m.direction?.response === "pending"
  ).length;
  const attentionCount = payReviewCount + pendingPlayerCount;

  const kpiCells: FigureCell[] = [
    {
      key: "subs",
      label: t("mandate.kpiSubsidiaries"),
      value: formatCount(members.length),
      sub: t("mandate.kpiOperatorsSub", { npp: nppCount, player: playerCount }),
    },
    {
      key: "mandates",
      label: t("mandate.kpiActiveMandates"),
      value: `${formatCount(activeMandateCount)} / ${formatCount(members.length)}`,
      sub:
        unformalizedCount > 0
          ? t("mandate.kpiUnformalizedSub", { count: unformalizedCount })
          : t("mandate.kpiAllFormalized"),
    },
    {
      key: "capex",
      label: t("mandate.kpiCapitalPolicy"),
      value: t("mandate.kpiAuthorizedVal", { count: capexAuthorizedCount }),
      sub: t("mandate.kpiFrozenSub", { count: capexFrozenCount }),
    },
    {
      key: "attention",
      label: t("mandate.kpiAttention"),
      value:
        attentionCount > 0 ? (
          <span className="text-warning">{formatCount(attentionCount)}</span>
        ) : (
          <span className="text-success">{t("mandate.kpiAllClear")}</span>
        ),
      sub:
        attentionCount > 0
          ? t("mandate.kpiAttentionSub", {
              pay: payReviewCount,
              pending: pendingPlayerCount,
            })
          : t("mandate.kpiNoOpenReviews"),
    },
  ];

  return (
    <div className="space-y-5">
      <div className="border-b border-card-border pb-3">
        <h2 className="text-heading font-semibold text-foreground">{t("mandate.title")}</h2>
        <p className="mt-0.5 text-body-sm text-muted">{t("mandate.subtitle")}</p>
      </div>

      {!data.directionsEnabled && (
        <NoticeStrip tone="warning" tag="PENDING">
          {t("directionsPending")}
        </NoticeStrip>
      )}

      {data.canManage && members.length > 0 && (
        <FiguresGrid cells={kpiCells} columns={{ base: 2, md: 4, lg: 4 }} />
      )}

      {data.canManage && validSelected.length > 0 && (
        <div
          role="region"
          aria-label={t("mandate.bulkTitle")}
          className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--corp-rad,6px)] border border-gold/50 bg-gold/5 px-3.5 py-2.5"
        >
          <div className="flex flex-wrap items-center gap-2 text-body-sm">
            <span className="font-semibold text-foreground">
              {t("mandate.selectedCount", { count: validSelected.length })}
            </span>
            <span className="text-muted">{t("mandate.bulkQuickHint")}</span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {MANDATE_PRESET_KEYS.map((preset) => (
              <SmallButton
                key={preset}
                type="button"
                tone={preset === "growthEngine" ? "primary" : "default"}
                disabled={busy}
                title={t("mandate.presetHints." + preset)}
                onClick={() => void applyBulkPreset(preset)}
              >
                {t("mandate.presets." + preset)}
              </SmallButton>
            ))}
            <SmallButton type="button" disabled={busy} onClick={() => setSelectedIds([])}>
              {t("mandate.clearSelection")}
            </SmallButton>
          </div>
        </div>
      )}

      {!members.length ? (
        <NoticeStrip tone="info" tag="NOTE">
          <span className="text-muted">{t("directionUI.empty")}</span>
        </NoticeStrip>
      ) : !data.canManage ? (
        <div className="space-y-3">
          {members.map((member) => (
            <PlayerSelfDirectionRow
              key={member.id}
              member={member}
              regionNames={regionNames}
              busy={busy}
              save={save}
            />
          ))}
        </div>
      ) : (
        <DenseSection
          title={t("mandate.rosterTitle")}
          meta={t("mandate.rosterMeta", { count: members.length })}
          actions={
            formalizedNppMembers.length > 0 ? (
              <SmallButton type="button" disabled={busy} onClick={toggleAllNpp}>
                {allNppSelected ? t("mandate.clearSelection") : t("mandate.selectAllNpp")}
              </SmallButton>
            ) : undefined
          }
        >
          <TableScroll>
            <table className="w-full border-collapse text-body-sm [&_td]:py-3">
              <thead>
                <tr>
                  {formalizedNppMembers.length > 0 && (
                    <Th className="w-9">
                      <DarkCheckbox
                        ariaLabel={t("mandate.selectAllNpp")}
                        checked={allNppSelected}
                        disabled={busy}
                        onChange={toggleAllNpp}
                      />
                    </Th>
                  )}
                  <Th className="min-w-56">{t("mandate.columns.subsidiary")}</Th>
                  <Th className="min-w-44">{t("mandate.columns.executive")}</Th>
                  <Th className="min-w-64">{t("mandate.columns.mandate")}</Th>
                  <Th className="min-w-28">{t("mandate.columns.gates")}</Th>
                  <Th align="right">{t("mandate.columns.actions")}</Th>
                </tr>
              </thead>
              <tbody>
                {members.map((m) => (
                  <RosterRow
                    key={m.id}
                    member={m}
                    showSelectCol={formalizedNppMembers.length > 0}
                    selectable={m.operator === "npp" && m.isFormalized !== false}
                    selected={validSelected.includes(m.id)}
                    onToggleSelect={() => toggleOne(m.id)}
                    regionNames={regionNames}
                    busy={busy}
                    save={save}
                    onOpen={(tab) => setDrawerState({ memberId: m.id, tab })}
                  />
                ))}
              </tbody>
            </table>
          </TableScroll>
        </DenseSection>
      )}

      {data.canManage && activeMember && drawerState && (
        <GroupMandateDrawer
          key={
            activeMember.id + ":" + drawerState.tab + ":" + (activeMember.direction?.revision ?? "")
          }
          member={activeMember}
          data={data}
          busy={busy}
          save={save}
          initialTab={drawerState.tab}
          onRefresh={onRefresh}
          memberPosition={
            members.length > 1
              ? {
                  index: activeIndex,
                  total: members.length,
                  onPrev: () => {
                    const prev = members[(activeIndex - 1 + members.length) % members.length];
                    if (prev) setDrawerState({ memberId: prev.id, tab: "mandate" });
                  },
                  onNext: () => {
                    const next = members[(activeIndex + 1) % members.length];
                    if (next) setDrawerState({ memberId: next.id, tab: "mandate" });
                  },
                }
              : undefined
          }
          close={() => setDrawerState(null)}
        />
      )}
    </div>
  );
}

function RosterRow({
  member: m,
  showSelectCol,
  selectable,
  selected,
  onToggleSelect,
  regionNames,
  busy,
  save,
  onOpen,
}: {
  member: Member;
  showSelectCol: boolean;
  selectable: boolean;
  selected: boolean;
  onToggleSelect: () => void;
  regionNames: Map<string, string>;
  busy: boolean;
  save: Props["save"];
  onOpen: (tab: MandateDrawerTab) => void;
}) {
  const t = useTranslations("corporations.group");
  const npp = m.operator === "npp";
  const d = m.direction;
  const hasPayDemand = Boolean(npp && m.ceoPay?.demand);
  const gates = summarizeOperatorGates(m.operatorPolicy?.actions);

  const lockedGateNames = Object.entries(m.operatorPolicy?.actions ?? {})
    .filter(([, perm]) => perm === "never" || perm === "ask")
    .map(([act, perm]) => `${t("mandate.actionsList." + act)}: ${t("mandate.permissions." + perm)}`)
    .join(" | ");

  const allRegionLabels = (d?.regions ?? []).map((rid) => regionNames.get(rid) ?? rid);
  const compactRegions =
    allRegionLabels.length > 3
      ? `${allRegionLabels.slice(0, 3).join(", ")} +${allRegionLabels.length - 3}`
      : allRegionLabels.join(", ");

  const subsidiaryMeta: Array<{ key: string; node: ReactNode }> = [];
  if (m.tickerSymbol) {
    subsidiaryMeta.push({
      key: "ticker",
      node: <span className="font-mono">{m.tickerSymbol}</span>,
    });
  }
  if (m.parentControl) {
    subsidiaryMeta.push({
      key: "control",
      node: (
        <span className="font-mono tabular-nums">
          {t("directionUI.votingControl", {
            percent: formatPercent(m.parentControl.votingPercent, 1).replace("%", ""),
          })}
        </span>
      ),
    });
  }
  if (m.governanceGrade) {
    const govTone =
      m.governanceGrade === "A" || m.governanceGrade === "B"
        ? "text-success"
        : m.governanceGrade === "D"
          ? "text-warning"
          : m.governanceGrade === "F"
            ? "text-error"
            : "text-muted";
    subsidiaryMeta.push({
      key: "gov",
      node: (
        <span className={`font-mono ${govTone}`}>
          {t("mandate.govGradeShort", { grade: m.governanceGrade })}
        </span>
      ),
    });
  }
  if (m.isFormalized === false) {
    subsidiaryMeta.push({
      key: "unformalized",
      node: <span className="text-warning">{t("mandate.unformalizedBadge")}</span>,
    });
  }

  const mandateMeta: Array<{ key: string; node: ReactNode }> = [];
  if (npp && d) {
    mandateMeta.push({
      key: "capex",
      node: (
        <span className={d.allowInvestment ? "text-success" : "text-warning"}>
          {t(d.allowInvestment ? "mandate.capexOn" : "mandate.capexFrozen")}
        </span>
      ),
    });
    if (d.primaryIndustryOnly) {
      mandateMeta.push({ key: "primary", node: t("mandate.primaryOnlyShort") });
    }
  } else if (!npp && d) {
    const responseTone =
      d.response === "acknowledged"
        ? "text-success"
        : d.response === "declined"
          ? "text-error"
          : "text-warning";
    mandateMeta.push({
      key: "response",
      node: <span className={responseTone}>{t("directionUI." + d.response)}</span>,
    });
  }
  if (npp && (m.parentDividendFloorPct ?? 0) > 0) {
    mandateMeta.push({
      key: "div",
      node: (
        <span className="font-mono tabular-nums">
          {t("mandate.divShort", { pct: formatPercent(m.parentDividendFloorPct ?? 0, 0) })}
        </span>
      ),
    });
  }
  if (npp && d?.kpi) {
    mandateMeta.push({
      key: "kpi",
      node: (
        <span className="font-mono tabular-nums text-foreground">
          {t("mandate.kpiCompact." + d.kpi.kind, {
            target: d.kpi.targetValue,
            end: d.kpi.endTurn,
          })}
        </span>
      ),
    });
  }
  if (compactRegions) {
    mandateMeta.push({
      key: "regions",
      node: <span title={allRegionLabels.join(", ")}>{compactRegions}</span>,
    });
  }

  const gateParts: Array<{ key: string; node: ReactNode }> = [];
  if (gates.ask > 0) {
    gateParts.push({
      key: "ask",
      node: (
        <span className="font-mono tabular-nums text-warning">
          {t("mandate.gatesAskCount", { count: gates.ask })}
        </span>
      ),
    });
  }
  if (gates.never > 0) {
    gateParts.push({
      key: "never",
      node: (
        <span className="font-mono tabular-nums text-error">
          {t("mandate.gatesBlockedCount", { count: gates.never })}
        </span>
      ),
    });
  }

  return (
    <tr
      className={`border-b border-card-border/60 transition-colors hover:bg-card-elevated/40 ${
        selected ? "bg-gold/5" : ""
      }`}
    >
      {showSelectCol && (
        <Td align="left" numeric={false}>
          {selectable ? (
            <DarkCheckbox
              ariaLabel={m.name}
              checked={selected}
              disabled={busy}
              onChange={onToggleSelect}
            />
          ) : null}
        </Td>
      )}

      {/* Subsidiary */}
      <Td align="left" numeric={false}>
        <div className="flex items-center gap-2.5">
          <CorporationLogo logoUrl={m.logoUrl} name={m.name} size="h-7 w-7" />
          <div className="min-w-0">
            <Link
              href={"/corporation/" + m.pathId}
              className="block whitespace-nowrap font-semibold text-foreground hover:underline"
            >
              {m.name}
            </Link>
            {subsidiaryMeta.length > 0 && (
              <div className="mt-0.5 whitespace-nowrap text-body-sm text-muted">
                {joinWithDots(subsidiaryMeta)}
              </div>
            )}
          </div>
        </div>
      </Td>

      {/* Executive */}
      <Td align="left" numeric={false}>
        {npp ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => onOpen(hasPayDemand ? "pay" : "executive")}
            className="group text-left disabled:opacity-60"
          >
            <div className="flex items-baseline gap-1.5 whitespace-nowrap">
              <span className="font-medium text-foreground group-hover:underline">
                {m.ceoName ?? t("mandate.vacantCeo")}
              </span>
              {m.ceoLevel != null && (
                <span className="font-mono text-body-sm text-gold">
                  {t("mandate.levelBadge", { level: m.ceoLevel })}
                </span>
              )}
            </div>
            <div className="mt-0.5 whitespace-nowrap text-body-sm text-muted">
              {m.ceoStyle ? formatCeoStyle(m.ceoStyle) : ""}
              {m.ceoStyle && m.ceoSalary != null ? " · " : ""}
              {m.ceoSalary != null && (
                <span className="font-mono tabular-nums">
                  {t("mandate.salaryDailyShort", { amount: formatCount(m.ceoSalary) })}
                </span>
              )}
              {m.ceoAlignment != null && m.ceoAlignmentBand && (
                <>
                  {" · "}
                  <span
                    title={
                      (m.ceoFrictionOverheadPp ?? 0) > 0
                        ? t("mandate.alignmentFrictionNote", { pp: m.ceoFrictionOverheadPp })
                        : undefined
                    }
                    className={
                      m.ceoAlignmentBand === "aligned"
                        ? "text-success"
                        : m.ceoAlignmentBand === "friction"
                          ? "text-warning"
                          : "text-muted"
                    }
                  >
                    {t("mandate.alignmentShort." + m.ceoAlignmentBand, { score: m.ceoAlignment })}
                  </span>
                </>
              )}
            </div>
          </button>
        ) : (
          <div className="whitespace-nowrap">
            <div className="font-medium text-foreground">{t("player")}</div>
            <div className="mt-0.5 text-body-sm text-muted">{t("playerSuggestion")}</div>
          </div>
        )}
      </Td>

      {/* Mandate */}
      <Td align="left" numeric={false} wrap>
        <div className="font-medium text-foreground">
          {d ? t("objectives." + d.objective) : t("mandate.autonomous")}
        </div>
        <div className="mt-0.5 text-body-sm text-muted">
          {mandateMeta.length > 0
            ? joinWithDots(mandateMeta)
            : npp
              ? t("mandate.noRestrictions")
              : t("noDirection")}
        </div>
      </Td>

      {/* Permissions */}
      <Td align="left" numeric={false}>
        {!npp ? (
          <span className="whitespace-nowrap text-muted">{t("mandate.playerAutonomousGates")}</span>
        ) : !gates.hasOverrides ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => onOpen("permissions")}
            className="whitespace-nowrap text-muted hover:text-foreground hover:underline disabled:opacity-60"
          >
            {t("mandate.defaultGates")}
          </button>
        ) : (
          <button
            type="button"
            disabled={busy}
            title={lockedGateNames || undefined}
            onClick={() => onOpen("permissions")}
            className="whitespace-nowrap text-left hover:underline disabled:opacity-60"
          >
            {gateParts.length > 0 ? (
              joinWithDots(gateParts)
            ) : (
              <span className="text-foreground">{t("mandate.gatesAllOpen")}</span>
            )}
          </button>
        )}
      </Td>

      {/* Actions */}
      <Td align="right" numeric={false}>
        <div className="inline-flex items-center justify-end gap-1.5 whitespace-nowrap">
          {hasPayDemand && (
            <SmallButton type="button" tone="primary" disabled={busy} onClick={() => onOpen("pay")}>
              {t("mandate.openPayReview")}
            </SmallButton>
          )}
          <SmallButton type="button" disabled={busy} onClick={() => onOpen("mandate")}>
            {t(npp ? "directionUI.edit" : "directionUI.editSuggestion")}
          </SmallButton>
          {m.canEdit && d && !npp && (
            <>
              {(["acknowledged", "declined"] as const).map((response) => (
                <SmallButton
                  key={response}
                  type="button"
                  disabled={busy || d.response === response}
                  onClick={() =>
                    void save({ action: "respond", response, revision: d.revision }, m.id)
                  }
                >
                  {t(response)}
                </SmallButton>
              ))}
            </>
          )}
          {npp && (
            <Link
              href={"/corporation/" + m.pathId + "?tab=operations&sub=sectors"}
              title={t("directionUI.manageSectors")}
              aria-label={`${t("directionUI.manageSectors")} ${m.name}`}
              className="inline-flex h-7 w-7 items-center justify-center rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border bg-background text-muted transition-colors hover:bg-card-elevated hover:text-foreground"
            >
              <ArrowUpRight size={14} aria-hidden="true" />
            </Link>
          )}
        </div>
      </Td>
    </tr>
  );
}

/** Focused self-view when a player CEO of a subsidiary inspects their parent's suggestion. */
function PlayerSelfDirectionRow({
  member: m,
  regionNames,
  busy,
  save,
}: {
  member: Member;
  regionNames: Map<string, string>;
  busy: boolean;
  save: Props["save"];
}) {
  const t = useTranslations("corporations.group");
  const d = m.direction;
  const regionsText = (d?.regions ?? []).map((rid) => regionNames.get(rid) ?? rid).join(", ");

  return (
    <DenseSection title={m.name} meta={t("playerSuggestion")}>
      <div className="space-y-3 pt-2">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <p className="font-semibold text-foreground">
              {d ? t("objectives." + d.objective) : t("noDirection")}
            </p>
            {d && (
              <p className="text-body-sm text-muted">
                {t("mandate.shortDescriptions." + d.objective)}
              </p>
            )}
            <p className="text-body-sm text-muted">{regionsText || t("directionUI.noRegions")}</p>
          </div>
          {d && (
            <span
              className={`text-body-sm font-medium ${
                d.response === "acknowledged"
                  ? "text-success"
                  : d.response === "declined"
                    ? "text-error"
                    : "text-warning"
              }`}
            >
              {t("directionUI." + d.response)}
            </span>
          )}
        </div>
        {d && (
          <p className="text-body-sm text-muted">
            {t("directionUI.setTurn", { turn: d.setTurn })} ·{" "}
            {t("directionUI." + d.response + "Help")}
          </p>
        )}
        {m.canEdit && d && (
          <div className="flex flex-wrap gap-2 pt-1">
            {(["acknowledged", "declined"] as const).map((response) => (
              <SmallButton
                key={response}
                type="button"
                tone={response === "acknowledged" ? "primary" : "default"}
                disabled={busy || d.response === response}
                onClick={() =>
                  void save({ action: "respond", response, revision: d.revision }, m.id)
                }
              >
                {t(response)}
              </SmallButton>
            ))}
          </div>
        )}
      </div>
    </DenseSection>
  );
}
