"use client";

import { getCountryDisplayName } from "@/lib/country/countryDisplayNames";
import type { CountryId } from "@/lib/constants/countriesCore";
import { WikiHelpLink } from "@/components/wiki/WikiHelpLink";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { Skeleton } from "@/components/ui/Skeleton";
import { useCurrency } from "@/contexts/CurrencyContext";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { CORP_LANE_EFFECT_SCALE } from "@/lib/constants/techTree/effects";
import { useTranslations } from "next-intl";
import { estimateQualityAfterTechScore } from "@/lib/market/brandQuality";
import { DenseSection, InlineStatus, KVList, KVRow, SmallButton } from "./dense/DenseKit";
import { apiErrorText } from "@/lib/errors/catalog";

type Lane = "generic" | "sector";
type EffectCategory =
  | "margin"
  | "growth"
  | "input"
  | "output"
  | "dominance"
  | "tariff"
  | "expansion"
  | "marketing"
  | "logistics"
  | "method";

interface TechEffectView {
  methodOpenings?: { countryId: string; year: number; open: boolean }[];
  licensingYears?: number;
  category: EffectCategory;
  label: string;
}
interface TechNode {
  id: string;
  name: string;
  description: string;
  slot: number;
  parentSlot: number | null;
  prereqSlots?: number[];
  exclusiveGroup?: string | null;
  cost: number;
  cashCost: number | null;
  /** Estimated per-turn money the node is worth to this corp; null if none. */
  valuePerTurn?: number | null;
  /** Turns the cash price takes to earn back; null if the node has no running value. */
  paybackTurns?: number | null;
  /** Every effect is an input reduction and the input cap is already reached. */
  noRemainingBenefit?: boolean;
  effects: TechEffectView[];
  inputEfficiencyContributionPct?: number | null;
  unlocksStrategy: string | null;
  owned: boolean;
  /** Owned, but from before the previous decade, so its plant effects no longer apply. */
  effectExpired?: boolean;
  autoGranted: boolean;
  tierClosed: boolean;
  laneLocked: boolean;
  prereqMet: boolean;
  pathLocked: boolean;
  affordable: boolean;
  image: string;
}
interface TechDecade {
  id: string;
  label: string;
  reached: boolean;
  autoGrantedDecade: boolean;
  committedLane: Lane | null;
  lanes: { generic: TechNode[]; sector: TechNode[] };
}
interface TechResponse {
  enabled: boolean;
  sectorLabel?: string;
  currencyCode?: string;
  currentDecadeId?: string;
  isCeo?: boolean;
  redacted?: boolean;
  rdScore?: number | null;
  rdScoreExact?: number | null;
  averageQuality?: number | null;
  rdBudget?: number | null;
  rdGainPerTurn?: number | null;
  rdDecayPerTurn?: number | null;
  /** Set while the R&D budget is paying an active product's development. */
  rdFundedProduct?: { label: string; sharePct: number; remainingCost: number } | null;
  liquidCapital?: number | null;
  cashPricing?: {
    dailyGrossOperatingScale: number;
    defaultRevenueFraction: number;
    capacityFloorApplied: boolean;
    minimumCashCost?: number;
    valuedMinimumCashCost?: number;
  } | null;
  plantOutputPct?: number | null;
  plantOutputCapPct?: number | null;
  inputEfficiencyPct?: number | null;
  inputEfficiencyCapPct?: number | null;
  /** Pre-start-decade tech, outside the caps. Zero when the world does not count it. */
  eraBaseline?: { plantOutputPct: number; inputEfficiencyPct: number } | null;
  unlockedStrategyNames?: string[];
  totalNodes?: number;
  techsUnlocked?: number;
  unlockableCount?: number;
  breakthroughChance?: number | null;
  breakthroughInterval?: number;
  decades?: TechDecade[];
  frontier?: {
    open: boolean;
    outputCount: number;
    inputCount: number;
    nextCost: number;
    outputPctPerProgramme: number;
    inputPctPerProgramme: number;
    affordable: boolean;
  } | null;
}
interface TechTabProps {
  corporationId: string;
  isCeo: boolean;
}

/** Decade labels arrive as "2019–2029"; player copy carries no dashes. */
function decadeLabel(label: string): string {
  return label.replace(/\s*[–—]\s*/g, " to ");
}

const formatResearchRate = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 3,
  signDisplay: "exceptZero",
});

export default function TechTab({ corporationId, isCeo }: TechTabProps) {
  const { toInternalFrom, formatFull, formatAmount } = useCurrency();
  const t = useTranslations("corporations.techTree");
  const [data, setData] = useState<TechResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busyNode, setBusyNode] = useState<string | null>(null);
  const [confirmNode, setConfirmNode] = useState<{
    node: TechNode;
    lane: Lane;
    decade: string;
  } | null>(null);
  const [confirmAbandon, setConfirmAbandon] = useState<TechDecade | null>(null);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [dismissUnlock, setDismissUnlock] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/corporation/${corporationId}/tech`);
      const json = (await res.json()) as TechResponse;
      if (!res.ok) setError((json as { error?: string }).error ?? "Failed to load tech tree");
      else {
        setData(json);
        setError("");
      }
    } catch {
      setError("Failed to load tech tree");
    } finally {
      setLoading(false);
    }
  }, [corporationId]);

  useEffect(() => {
    void load();
  }, [load]);

  const doUnlock = useCallback(async () => {
    if (!confirmNode) return;
    setBusyNode(confirmNode.node.id);
    setMsg(null);
    try {
      const res = await fetch(`/api/corporation/${corporationId}/tech/unlock`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nodeId: confirmNode.node.id }),
      });
      const json = (await res.json()) as { error?: string };
      if (!res.ok) setMsg({ kind: "err", text: apiErrorText(json, "Unlock failed") });
      else {
        setMsg({ kind: "ok", text: `Unlocked ${confirmNode.node.name}.` });
        await load();
      }
    } catch {
      setMsg({ kind: "err", text: "Unlock failed" });
    } finally {
      setBusyNode(null);
      setConfirmNode(null);
    }
  }, [confirmNode, corporationId, load]);

  const doAbandon = useCallback(async () => {
    if (!confirmAbandon) return;
    setMsg(null);
    try {
      const res = await fetch(`/api/corporation/${corporationId}/tech/abandon`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decadeId: confirmAbandon.id }),
      });
      const json = (await res.json()) as { error?: string };
      if (!res.ok) setMsg({ kind: "err", text: apiErrorText(json, "Abandon failed") });
      else {
        setMsg({ kind: "ok", text: `Abandoned ${decadeLabel(confirmAbandon.label)}.` });
        await load();
      }
    } catch {
      setMsg({ kind: "err", text: "Abandon failed" });
    } finally {
      setConfirmAbandon(null);
    }
  }, [confirmAbandon, corporationId, load]);

  const doFrontier = useCallback(
    async (kind: "output" | "input") => {
      setBusyNode(`frontier-${kind}`);
      setMsg(null);
      try {
        const res = await fetch(`/api/corporation/${corporationId}/tech/frontier`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ kind }),
        });
        const json = (await res.json()) as { error?: string };
        if (!res.ok) setMsg({ kind: "err", text: apiErrorText(json, "Programme failed") });
        else {
          setMsg({ kind: "ok", text: "Frontier programme funded." });
          await load();
        }
      } catch {
        setMsg({ kind: "err", text: "Programme failed" });
      } finally {
        setBusyNode(null);
      }
    },
    [corporationId, load]
  );

  const reached = useMemo(() => (data?.decades ?? []).filter((d) => d.reached), [data]);
  const current = useMemo(
    () => reached.find((d) => d.id === data?.currentDecadeId) ?? reached[reached.length - 1],
    [reached, data]
  );
  const history = useMemo(() => reached.filter((d) => d.id !== current?.id), [reached, current]);
  // Only the current and the immediately-previous decade still apply
  // per-turn effects (see getSectorTechEffectsForYear); everything older is
  // inert baseline tech. `reached` preserves TECH_DECADES order and `current`
  // is always its last entry, so the previous decade is the one right before it.
  const previousDecadeId = reached.length >= 2 ? reached[reached.length - 2].id : null;

  if (loading) {
    return (
      <div className="space-y-2">
        <Skeleton className="h-4 w-48" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }
  if (error) {
    return <InlineStatus message={error} tone="error" className="py-2" />;
  }
  if (!data || data.enabled === false) {
    return (
      <p className="py-2 text-body-sm text-muted">
        The sector tech-tree system is not currently enabled.
      </p>
    );
  }
  if (data.redacted) {
    return (
      <p className="py-2 text-body-sm text-muted">
        This corporation is private. Its technology choices are visible only to the CEO.
      </p>
    );
  }

  const viewerIsCeo = (data.isCeo ?? isCeo) === true;
  const code = data.currencyCode ?? "USD";
  const fmtCash = (n: number | null | undefined) =>
    n == null ? "n/a" : formatFull(toInternalFrom(n, code as CurrencyCode), code as CurrencyCode);
  // Node prices in the tables: compact, the exact figure is in the unlock dialog.
  const fmtCashShort = (n: number | null | undefined) =>
    n == null ? "n/a" : formatAmount(toInternalFrom(n, code as CurrencyCode), code as CurrencyCode);
  const qualityEstimate =
    confirmNode && data.averageQuality != null && data.rdScoreExact != null
      ? {
          before: data.averageQuality,
          after: estimateQualityAfterTechScore(
            data.averageQuality,
            data.rdScoreExact,
            Math.max(0, data.rdScoreExact - confirmNode.node.cost)
          ),
        }
      : null;
  const previous = reached.find((d) => d.id === previousDecadeId);
  const methods = data.unlockedStrategyNames ?? [];
  const chancePct = Math.round((data.breakthroughChance ?? 0) * 100);

  return (
    <div className="space-y-6">
      <div className="grid gap-x-8 gap-y-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        <DenseSection
          title={`${data.sectorLabel ?? "Sector"} tech tree`}
          actions={<WikiHelpLink screen="corporation-tech" />}
        >
          <div className="space-y-2 py-1 text-body-sm text-muted">
            <p>
              Spend R&amp;D points and cash to research technologies. Each decade splits into two
              tracks: the Corporate track applies operating bonuses at{" "}
              {CORP_LANE_EFFECT_SCALE * 100}% strength across your sectors, while the Sector track
              gives full-strength bonuses to your primary {data.sectorLabel?.toLowerCase()} sectors
              only. Commit to one track per decade and research its branch in order.{" "}
              {t("firstUnlockCommits")} {t("futureDecadesLocked")} {t("baselineResearchGrant")}
            </p>
            {current && (
              <p>
                Active effect window:{" "}
                <span className="text-foreground">
                  {previous
                    ? `${decadeLabel(previous.label)} and ${decadeLabel(current.label)}`
                    : decadeLabel(current.label)}
                </span>
                . {t("activeWindowBonuses")} {t("olderDecadesInactive")}
              </p>
            )}
            {data.cashPricing && (
              <p>
                <span className="font-medium text-foreground">How cash prices work</span>{" "}
                <span>
                  When a technology has an estimated running benefit, its price targets one game
                  year of savings or extra operating profit, subject to a minimum
                  {data.cashPricing.valuedMinimumCashCost != null
                    ? ` of ${fmtCash(data.cashPricing.valuedMinimumCashCost)}`
                    : ""}
                  . Other technologies start at{" "}
                  {Math.round(data.cashPricing.defaultRevenueFraction * 100)}% of the
                  corporation&apos;s {fmtCash(data.cashPricing.dailyGrossOperatingScale)} daily
                  gross operating scale
                  {data.cashPricing.minimumCashCost != null
                    ? `, with a minimum of ${fmtCash(data.cashPricing.minimumCashCost)}`
                    : ", subject to a minimum"}
                  .
                  {data.cashPricing.capacityFloorApplied && (
                    <>
                      {" "}
                      Owned plant capacity is the minimum pricing basis, so mothballing does not
                      make research free.
                    </>
                  )}{" "}
                  Foreign sectors are converted into {code} at current exchange rates.
                </span>
              </p>
            )}
            <p>
              Every {data.breakthroughInterval ?? 6} turns there is one roll. The chance is your
              R&amp;D score divided by 200, guaranteed at 200. A hit adds 2% to 10% free capacity to
              one random sector (1% to 10% for extraction).
            </p>
          </div>
        </DenseSection>

        <DenseSection title="Research position">
          <KVList>
            <KVRow
              label="R&D points"
              value={(data.rdScore ?? 0).toLocaleString("en-US")}
              hint={
                data.rdGainPerTurn != null
                  ? `${formatResearchRate.format(data.rdGainPerTurn)}/turn after decay`
                  : undefined
              }
            />
            {data.rdBudget != null && (
              <KVRow
                label="R&D budget"
                value={`${fmtCash(data.rdBudget)}/day`}
                hint={
                  viewerIsCeo ? (
                    <Link
                      href={`/corporation/${corporationId}?tab=ceo#ceo-budget`}
                      className="underline"
                    >
                      Open CEO budget
                    </Link>
                  ) : undefined
                }
              />
            )}
            {data.rdFundedProduct && (
              <KVRow
                label="Product development"
                value={`${data.rdFundedProduct.sharePct}% goes to ${data.rdFundedProduct.label} development`}
                hint={`${fmtCash(data.rdFundedProduct.remainingCost)} still to pay. The rest goes to research.`}
              />
            )}
            <KVRow label="Cash" value={fmtCash(data.liquidCapital)} />
            <KVRow
              label="Techs unlocked"
              value={`${data.techsUnlocked ?? 0} / ${data.totalNodes ?? 0}`}
            />
            <KVRow
              label="Plant output"
              value={`+${data.plantOutputPct ?? 0}%`}
              hint={`cap +${data.plantOutputCapPct ?? 12}%`}
            />
            <KVRow
              label="Plant inputs"
              value={`−${data.inputEfficiencyPct ?? 0}%`}
              hint={`cap −${data.inputEfficiencyCapPct ?? 30}%`}
            />
            {data.eraBaseline &&
              (data.eraBaseline.plantOutputPct > 0 || data.eraBaseline.inputEfficiencyPct > 0) && (
                <KVRow
                  label="Era baseline"
                  value={`+${data.eraBaseline.plantOutputPct}% output, −${data.eraBaseline.inputEfficiencyPct}% inputs`}
                  hint="from earlier decades, on top of the caps"
                />
              )}
            <KVRow
              label="Production methods"
              value={methods.length}
              title={methods.length ? methods.join(", ") : "None unlocked"}
            />
            <KVRow
              label="Breakthrough chance"
              value={`${chancePct}%`}
              hint={`every ${data.breakthroughInterval ?? 6} turns`}
            />
          </KVList>
        </DenseSection>
      </div>

      {viewerIsCeo && (data.unlockableCount ?? 0) > 0 && !dismissUnlock && (
        <p className="flex flex-wrap items-center gap-2 text-body-sm text-warning">
          <span>
            <span className="font-mono font-medium">{data.unlockableCount}</span> technolog
            {data.unlockableCount === 1 ? "y is" : "ies are"} ready to unlock with your current
            R&amp;D and cash.
          </span>
          <button
            type="button"
            onClick={() => setDismissUnlock(true)}
            className="text-muted underline decoration-card-border underline-offset-2 hover:text-foreground"
          >
            Dismiss
          </button>
        </p>
      )}

      <InlineStatus message={msg?.text} tone={msg?.kind === "err" ? "error" : "success"} />

      {current && (
        <DecadeSection
          decade={current}
          caption="active decade"
          viewerIsCeo={viewerIsCeo}
          fmtCash={fmtCashShort}
          rdScore={data.rdScore}
          liquidCapital={data.liquidCapital}
          inputEfficiencyPct={data.inputEfficiencyPct}
          inputEfficiencyCapPct={data.inputEfficiencyCapPct}
          busyNode={busyNode}
          onUnlock={(node, lane) => setConfirmNode({ node, lane, decade: current.id })}
          onAbandon={() => setConfirmAbandon(current)}
        />
      )}

      {data.frontier && current && current.id === data.decades?.[data.decades.length - 1]?.id && (
        <DenseSection title="Frontier programmes">
          <div className="space-y-2 py-1 text-body-sm text-muted">
            <p>
              After the last research tier, R&amp;D funds repeatable programmes for your primary
              sector. Each output programme adds {data.frontier.outputPctPerProgramme}% plant
              output, each input programme cuts plant inputs by {data.frontier.inputPctPerProgramme}
              %, and each one costs 15% more than the last. The plant output and input caps above
              still apply.
            </p>
            <p>
              Funded so far:{" "}
              <span className="text-foreground">
                {data.frontier.outputCount} output, {data.frontier.inputCount} input
              </span>
              . Next programme:{" "}
              <span className="text-foreground">{data.frontier.nextCost} R&amp;D points</span>.
            </p>
            <p>
              The 2040s programme races pay a bigger prize to the first to finish.{" "}
              <a href="/frontier-races" className="text-foreground underline">
                See the race leaderboard
              </a>
              .
            </p>
            {!data.frontier.open ? (
              <p>Finish this tier&apos;s nine core technologies in your track to open them.</p>
            ) : (
              viewerIsCeo && (
                <div className="flex flex-wrap gap-2">
                  {(["output", "input"] as const).map((kind) => (
                    <button
                      key={kind}
                      type="button"
                      disabled={!data.frontier?.affordable || busyNode != null}
                      onClick={() => void doFrontier(kind)}
                      className="rounded border border-card-border px-2 py-1 text-foreground hover:bg-card-elevated disabled:opacity-40"
                    >
                      {kind === "output" ? "Fund output programme" : "Fund input programme"}
                    </button>
                  ))}
                </div>
              )
            )}
          </div>
        </DenseSection>
      )}

      {history.length > 0 && (
        <section className="space-y-4">
          <button
            type="button"
            onClick={() => setShowHistory((v) => !v)}
            aria-expanded={showHistory}
            className="flex w-full items-center justify-between border-b border-card-border pb-1.5 text-left"
          >
            <span className="text-body font-semibold text-foreground">
              Earlier decades{" "}
              <span className="text-body-sm font-normal text-muted">
                {history.length} of baseline tech
              </span>
            </span>
            <span className="text-body-sm text-muted">{showHistory ? "Hide" : "Show"}</span>
          </button>
          {showHistory &&
            history.map((decade) => (
              <DecadeSection
                key={decade.id}
                decade={decade}
                caption={
                  decade.id === previousDecadeId
                    ? "previous decade, still providing bonuses"
                    : "no longer providing bonuses"
                }
                inert={decade.id !== previousDecadeId}
                viewerIsCeo={viewerIsCeo}
                fmtCash={fmtCashShort}
                rdScore={data.rdScore}
                liquidCapital={data.liquidCapital}
                inputEfficiencyPct={data.inputEfficiencyPct}
                inputEfficiencyCapPct={data.inputEfficiencyCapPct}
                busyNode={busyNode}
                onUnlock={(node, lane) => setConfirmNode({ node, lane, decade: decade.id })}
                onAbandon={() => setConfirmAbandon(decade)}
              />
            ))}
        </section>
      )}

      {confirmNode && (
        <Modal open title={`Unlock ${confirmNode.node.name}?`} onClose={() => setConfirmNode(null)}>
          <div className="space-y-4">
            <p className="text-body text-foreground">
              Spend <strong>{confirmNode.node.cost} R&amp;D points</strong> and{" "}
              <strong>{fmtCash(confirmNode.node.cashCost)}</strong> cash.
              {confirmNode.node.parentSlot === null &&
                !reached.find((d) => d.id === confirmNode.decade)?.committedLane && (
                  <>
                    {" "}
                    {t("firstTrackConfirmation", {
                      track: t(`track.${confirmNode.lane}`),
                      decade: decadeLabel(
                        reached.find((d) => d.id === confirmNode.decade)?.label ??
                          confirmNode.decade
                      ),
                    })}{" "}
                    <strong>{t(`track.${confirmNode.lane}`)}</strong>{" "}
                    {t("firstTrackConfirmationEnd")}
                  </>
                )}
              {confirmNode.node.exclusiveGroup && <> {t("specializationConfirmation")}</>}
            </p>
            <p className="text-body text-muted">
              R&amp;D points left after unlocking{" "}
              <strong className="text-foreground">
                {((data.rdScore ?? 0) - confirmNode.node.cost).toLocaleString("en-US")}
              </strong>
              .
            </p>
            {qualityEstimate && (
              <p className="text-body text-muted">
                {t("qualityEstimate", {
                  before: qualityEstimate.before,
                  after: qualityEstimate.after,
                })}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <Button
                variant="secondary"
                onClick={() => setConfirmNode(null)}
                disabled={!!busyNode}
              >
                Cancel
              </Button>
              <Button variant="primary" onClick={() => void doUnlock()} disabled={!!busyNode}>
                {busyNode ? t("unlocking") : t("unlockTechnology")}
              </Button>
            </div>
          </div>
        </Modal>
      )}

      {confirmAbandon && (
        <Modal
          open
          title={`Abandon ${decadeLabel(confirmAbandon.label)}?`}
          onClose={() => setConfirmAbandon(null)}
        >
          <div className="space-y-4">
            <p className="text-body text-foreground">
              This removes every node you unlocked in {decadeLabel(confirmAbandon.label)} and frees
              the decade so you can choose the other track.{" "}
              <strong>No R&amp;D points or cash are refunded.</strong>
            </p>
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setConfirmAbandon(null)}>
                Cancel
              </Button>
              <Button variant="destructive" onClick={() => void doAbandon()}>
                Abandon
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

function DecadeSection({
  decade,
  caption,
  inert = false,
  viewerIsCeo,
  fmtCash,
  rdScore,
  liquidCapital,
  inputEfficiencyPct,
  inputEfficiencyCapPct,
  busyNode,
  onUnlock,
  onAbandon,
}: {
  decade: TechDecade;
  caption: string;
  inert?: boolean;
  viewerIsCeo: boolean;
  fmtCash: (n: number | null | undefined) => string;
  rdScore: number | null | undefined;
  liquidCapital: number | null | undefined;
  inputEfficiencyPct: number | null | undefined;
  inputEfficiencyCapPct: number | null | undefined;
  busyNode: string | null;
  onUnlock: (node: TechNode, lane: Lane) => void;
  onAbandon: () => void;
}) {
  const t = useTranslations("corporations.techTree");
  const canAbandon =
    viewerIsCeo && decade.reached && !decade.autoGrantedDecade && !!decade.committedLane;
  const meta = [caption, decade.autoGrantedDecade ? t("baselineResearch") : null]
    .filter(Boolean)
    .join(" · ");
  return (
    <DenseSection
      title={decadeLabel(decade.label)}
      meta={meta}
      actions={
        canAbandon ? (
          <SmallButton tone="danger" onClick={onAbandon}>
            {t("abandonDecade")}
          </SmallButton>
        ) : undefined
      }
      className={inert ? "opacity-70" : ""}
    >
      <div className="mb-3 flex flex-wrap items-center gap-2 border-b border-card-border pb-3 text-body-sm">
        {decade.autoGrantedDecade ? (
          <span className="text-muted">{t("completedBaseline")}</span>
        ) : decade.committedLane ? (
          <span className="text-warning">
            {t("committedTrack", { track: t(`track.${decade.committedLane}`) })}
          </span>
        ) : decade.reached ? (
          <span className="text-muted">{t("chooseTrack")}</span>
        ) : (
          <span className="text-muted">{t("decadeOpens", { year: decade.id })}</span>
        )}
        {decade.committedLane && !decade.autoGrantedDecade && (
          <span className="rounded-sm border border-warning/40 px-1.5 py-0.5 text-warning">
            {t("trackSelected", { track: t(`track.${decade.committedLane}`) })}
          </span>
        )}
      </div>
      <div className="grid gap-x-6 gap-y-6 pt-1 xl:grid-cols-2">
        {(["generic", "sector"] as Lane[]).map((lane) => (
          <LaneTree
            key={lane}
            lane={lane}
            decade={decade}
            viewerIsCeo={viewerIsCeo}
            fmtCash={fmtCash}
            rdScore={rdScore}
            liquidCapital={liquidCapital}
            inputEfficiencyPct={inputEfficiencyPct}
            inputEfficiencyCapPct={inputEfficiencyCapPct}
            busyNode={busyNode}
            onUnlock={onUnlock}
          />
        ))}
      </div>
    </DenseSection>
  );
}

function LaneTree({
  lane,
  decade,
  viewerIsCeo,
  fmtCash,
  rdScore,
  liquidCapital,
  inputEfficiencyPct,
  inputEfficiencyCapPct,
  busyNode,
  onUnlock,
}: {
  lane: Lane;
  decade: TechDecade;
  viewerIsCeo: boolean;
  fmtCash: (n: number | null | undefined) => string;
  rdScore: number | null | undefined;
  liquidCapital: number | null | undefined;
  inputEfficiencyPct: number | null | undefined;
  inputEfficiencyCapPct: number | null | undefined;
  busyNode: string | null;
  onUnlock: (node: TechNode, lane: Lane) => void;
}) {
  const t = useTranslations("corporations.techTree");
  const nodes = decade.lanes[lane];
  const bySlot = new Map(nodes.map((n) => [n.slot, n]));
  const dimmed = decade.committedLane != null && decade.committedLane !== lane;
  const owned = nodes.filter((n) => n.owned).length;
  const chosenSpec = decade.autoGrantedDecade
    ? undefined
    : [10, 11, 12].map((s) => bySlot.get(s)).find((n) => n?.owned);
  const status = (node: TechNode): ReactNode => {
    if (node.owned) {
      return node.autoGranted ? (
        <span className="text-muted" title={t("baselineAutoDetail")}>
          {t("baselineNoCost")}
        </span>
      ) : (
        <span className="text-success">{t("owned")}</span>
      );
    }
    if (
      !decade.reached ||
      node.tierClosed ||
      node.laneLocked ||
      node.pathLocked ||
      !node.prereqMet
    ) {
      return (
        <span className="text-muted">
          {node.tierClosed
            ? t("specializationClosed")
            : node.laneLocked
              ? t("lockedByTrack", { track: t(`track.${decade.committedLane ?? "generic"}`) })
              : node.pathLocked
                ? t("specializationLocked")
                : !decade.reached
                  ? t("availableFrom", { decade: decade.id })
                  : t("unlockPrerequisite", { technology: prerequisiteNames(node, bySlot) })}
        </span>
      );
    }
    if (node.noRemainingBenefit) {
      return (
        <span className="flex flex-col items-center gap-1">
          <SmallButton tone="primary" disabled onClick={() => undefined}>
            {t("unlock")}
          </SmallButton>
          <span className="text-warning">{t("noRemainingBenefit")}</span>
        </span>
      );
    }
    if (!viewerIsCeo) return <span className="text-muted">{t("available")}</span>;
    if (node.affordable) {
      return (
        <SmallButton
          tone="primary"
          disabled={busyNode === node.id}
          onClick={() => onUnlock(node, lane)}
        >
          {busyNode === node.id ? "…" : t("unlock")}
        </SmallButton>
      );
    }
    const shortfalls = [
      (rdScore ?? 0) < node.cost ? t("needsRd", { amount: node.cost - (rdScore ?? 0) }) : null,
      (liquidCapital ?? 0) < (node.cashCost ?? 0)
        ? t("needsCash", { amount: fmtCash((node.cashCost ?? 0) - (liquidCapital ?? 0)) })
        : null,
    ].filter((value): value is string => value !== null);
    return (
      <span className="text-warning">
        {shortfalls.length
          ? t("needs", { shortfalls: shortfalls.join(t("and")) })
          : t("notAvailable")}
      </span>
    );
  };

  return (
    <div
      className={`min-w-0 overflow-hidden rounded-[var(--corp-rad,6px)] border border-card-border ${dimmed ? "opacity-60" : ""}`}
    >
      <div className="relative h-16 overflow-hidden bg-card-elevated">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={nodes[0]?.image}
          alt=""
          loading="lazy"
          className="h-full w-full object-cover"
          onError={(event) => {
            const image = event.currentTarget;
            const placeholder = "https://cdn.ahousedividedgame.com/static/tech/placeholder.webp";
            if (!image.src.endsWith("/placeholder.webp")) image.src = placeholder;
          }}
        />
        <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/25 to-transparent" />
        <div className="absolute inset-x-3 bottom-2 flex items-end justify-between gap-2">
          <div>
            <h3 className="text-body-lg font-semibold text-white">{t(`track.${lane}`)}</h3>
            <p className="text-body-sm text-white/80">
              {lane === "generic" ? t("corporateEffect") : t("sectorEffect")}
            </p>
          </div>
          <span className="rounded bg-black/45 px-1.5 py-0.5 text-body-sm text-white">
            {t("ownedCount", { owned, total: nodes.length })}
          </span>
        </div>
      </div>
      <div className="space-y-3 p-3">
        {bySlot.get(1) && (
          <div className="mx-auto w-full max-w-sm">
            <TechNodeCard
              node={bySlot.get(1)!}
              fmtCash={fmtCash}
              status={status(bySlot.get(1)!)}
              inputEfficiencyPct={inputEfficiencyPct}
              inputEfficiencyCapPct={inputEfficiencyCapPct}
            />
          </div>
        )}
        {bySlot.has(2) || bySlot.has(3) ? (
          <>
            <BranchSplit
              leftActive={bySlot.get(1)?.owned ?? false}
              rightActive={bySlot.get(1)?.owned ?? false}
            />
            <div className="grid grid-cols-2 gap-3">
              {(
                [
                  [2, 4, 6, 8],
                  [3, 5, 7, 9],
                ] as const
              ).map((branch, branchIndex) => (
                <div key={branch[0]} className="flex min-w-0 flex-col items-center">
                  <p className="mb-1 text-body-sm font-medium uppercase tracking-wide text-muted">
                    {branchIndex === 0 ? t("leftBranch") : t("rightBranch")}
                  </p>
                  {branch.map((slot, index) => {
                    const node = bySlot.get(slot);
                    if (!node) return null;
                    const parent = bySlot.get(node.parentSlot ?? -1);
                    return (
                      <div key={slot} className="flex w-full flex-col items-center">
                        {index > 0 && <TreeConnector active={parent?.owned ?? false} />}
                        <TechNodeCard
                          node={node}
                          fmtCash={fmtCash}
                          status={status(node)}
                          inputEfficiencyPct={inputEfficiencyPct}
                          inputEfficiencyCapPct={inputEfficiencyCapPct}
                        />
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
          </>
        ) : null}
        {[10, 11, 12].some((slot) => bySlot.has(slot)) && (
          <>
            <div className="mt-2 border-t border-card-border pt-3 text-center">
              <p className="text-body-sm font-semibold text-foreground">
                {chosenSpec
                  ? t("specializationSelected", { name: chosenSpec.name })
                  : t("specializationChoice")}
              </p>
              <p className="mt-0.5 text-body-sm text-muted">
                {decade.autoGrantedDecade ? t("specializationsClosed") : t("chooseSpecialization")}
              </p>
            </div>
            <div className="grid grid-cols-3 gap-2">
              {[10, 11, 12].map((slot, index) => {
                const node = bySlot.get(slot);
                const capstone = bySlot.get(13 + index);
                if (!node) return null;
                const parentOwned = (node.prereqSlots ?? [8, 9]).some(
                  (prereqSlot) => bySlot.get(prereqSlot)?.owned
                );
                return (
                  <div key={slot} className="flex min-w-0 flex-col items-center">
                    <TreeConnector active={parentOwned} />
                    <TechNodeCard
                      node={node}
                      fmtCash={fmtCash}
                      status={status(node)}
                      inputEfficiencyPct={inputEfficiencyPct}
                      inputEfficiencyCapPct={inputEfficiencyCapPct}
                    />
                    {capstone && (
                      <>
                        <TreeConnector active={node.owned} />
                        <TechNodeCard
                          node={capstone}
                          fmtCash={fmtCash}
                          status={status(capstone)}
                          inputEfficiencyPct={inputEfficiencyPct}
                          inputEfficiencyCapPct={inputEfficiencyCapPct}
                        />
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function prerequisiteNames(node: TechNode, bySlot: Map<number, TechNode>): string {
  const slots = node.prereqSlots ?? (node.parentSlot == null ? [] : [node.parentSlot]);
  const names = slots.map((slot) => bySlot.get(slot)?.name).filter(Boolean);
  return names.length ? names.join(" or ") : "a prerequisite technology";
}

function TreeConnector({ active = false }: { active?: boolean }) {
  return (
    <div aria-hidden="true" className={`h-4 w-0.5 ${active ? "bg-success" : "bg-card-border"}`} />
  );
}

function BranchSplit({ leftActive, rightActive }: { leftActive: boolean; rightActive: boolean }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 100 20" preserveAspectRatio="none" className="h-5 w-full">
      <path
        d="M50 0V10H25V20"
        fill="none"
        stroke="currentColor"
        className={leftActive ? "text-success" : "text-card-border"}
        strokeWidth="1.4"
      />
      <path
        d="M50 10H75V20"
        fill="none"
        stroke="currentColor"
        className={rightActive ? "text-success" : "text-card-border"}
        strokeWidth="1.4"
      />
    </svg>
  );
}

function TechNodeCard({
  node,
  fmtCash,
  status,
  inputEfficiencyPct,
  inputEfficiencyCapPct,
}: {
  node: TechNode;
  fmtCash: (n: number | null | undefined) => string;
  status: ReactNode;
  inputEfficiencyPct: number | null | undefined;
  inputEfficiencyCapPct: number | null | undefined;
}) {
  const isOwned = node.owned;
  const expired = isOwned && !!node.effectExpired;
  const remainingInputEfficiency =
    inputEfficiencyPct != null && inputEfficiencyCapPct != null
      ? Math.max(0, inputEfficiencyCapPct - inputEfficiencyPct)
      : null;
  const inputEfficiencyClipped =
    !isOwned &&
    remainingInputEfficiency != null &&
    (node.inputEfficiencyContributionPct ?? 0) > remainingInputEfficiency;
  return (
    <article
      className={`w-full min-w-0 rounded-[calc(var(--corp-rad,6px)-2px)] border p-2.5 text-center ${
        expired
          ? "border-card-border bg-card-elevated/40"
          : isOwned
            ? "border-success/50 bg-success/5"
            : node.pathLocked
              ? "border-card-border bg-card-elevated/40 opacity-60"
              : "border-card-border bg-card-elevated/60"
      }`}
      title={node.description}
    >
      <h4 className="text-body-sm font-semibold leading-snug text-foreground">{node.name}</h4>
      <p className="mt-1 line-clamp-3 text-body-sm leading-snug text-muted">{node.description}</p>
      {inputEfficiencyClipped && (
        <p className="mt-1.5 text-body-sm font-medium text-warning">
          {remainingInputEfficiency === 0
            ? `This input reduction adds nothing because the ${inputEfficiencyCapPct}% cap is reached.`
            : `Some of this input reduction exceeds the ${inputEfficiencyCapPct}% cap. Only ${
                Math.round((remainingInputEfficiency ?? 0) * 10) / 10
              } points of it still apply.`}
        </p>
      )}
      {node.effects.length > 0 && (
        <ul className="mt-1.5 space-y-1 text-body-sm leading-snug text-muted">
          {node.effects.map((effect, index) => (
            <li key={`${effect.category}-${index}`}>
              {effect.label}
              {!!effect.methodOpenings?.length && (
                <ul className="mt-0.5">
                  {effect.methodOpenings.map(({ countryId, year, open }) => (
                    <li key={countryId}>
                      {open ? "Open" : "Opens"} in {getCountryDisplayName(countryId as CountryId)}{" "}
                      {open ? "since" : "in"} {year}
                    </li>
                  ))}
                </ul>
              )}
              {!!effect.methodOpenings?.length && !!effect.licensingYears && (
                <p>
                  Licensing can bring this forward by up to {effect.licensingYears} years if a
                  company abroad already uses the method.
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
      {!isOwned && (
        <p className="mt-1.5 text-body-sm tabular-nums text-muted">
          {node.cost} R&amp;D · {fmtCash(node.cashCost)}
        </p>
      )}
      {expired && (
        <p
          className="mt-1.5 text-body-sm font-medium text-warning"
          title="A tech's plant effects and dominance shield apply only in its own decade and the one after it."
        >
          Effect expired: older than last decade
        </p>
      )}
      {node.valuePerTurn != null && (
        <p className="mt-0.5 text-body-sm tabular-nums text-muted">
          Worth about {fmtCash(node.valuePerTurn)}/turn
          {!isOwned && node.paybackTurns != null && ` · pays back in ${node.paybackTurns} turns`}
        </p>
      )}
      <div className="mt-2 text-body-sm leading-snug">{status}</div>
    </article>
  );
}
