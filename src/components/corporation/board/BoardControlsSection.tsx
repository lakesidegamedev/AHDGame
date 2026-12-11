"use client";

import { useTranslations } from "next-intl";

import { boardHelp } from "@/lib/corporations/board/helpText";
import { formatScore } from "@/lib/ui/numbers";
import { PILL_TRACK, pillClass } from "@/components/ui/selectedState";
import { DenseSection, KVList, KVRow, SmallButton } from "../dense/DenseKit";
import {
  BOARD_INPUT_CLASS,
  resolveRecommendedCeoSalary,
  type BoardData,
  type BoardMoney,
} from "./types";

interface BoardControlsSectionProps {
  boardData: BoardData;
  money: BoardMoney;
  dividendRate: number;
  setDividendRate: (val: number) => void;
  submittingDividend: boolean;
  onApproveDividend: () => void;
  onElectChair: (seat: number) => void;
  ceoSalary: number;
  setCeoSalary: (val: number) => void;
  submittingCeoComp: boolean;
  onApproveCeoComp: () => void;
  poisonPillActive: boolean;
  onTogglePoisonPill: () => void;
  goldenParachute: boolean;
  onToggleGoldenParachute: () => void;
  doCoverage: number;
  setDoCoverage: (val: number) => void;
  submittingInsurance: boolean;
  onPurchaseInsurance: () => void;
  observerName: string;
  setObserverName: (val: string) => void;
  observerShares: number;
  setObserverShares: (val: number) => void;
  submittingObserver: boolean;
  onAppointObserver: () => void;
  onRemoveObserver: (characterId: string) => void;
}

export default function BoardControlsSection({
  boardData,
  money,
  dividendRate,
  setDividendRate,
  submittingDividend,
  onApproveDividend,
  onElectChair,
  ceoSalary,
  setCeoSalary,
  submittingCeoComp,
  onApproveCeoComp,
  poisonPillActive,
  onTogglePoisonPill,
  goldenParachute,
  onToggleGoldenParachute,
  doCoverage,
  setDoCoverage,
  submittingInsurance,
  onPurchaseInsurance,
  observerName,
  setObserverName,
  observerShares,
  setObserverShares,
  submittingObserver,
  onAppointObserver,
  onRemoveObserver,
}: BoardControlsSectionProps) {
  const t = useTranslations("corporations.board");
  const seatedDirectors = boardData.board.filter((s) => Boolean(s.directorName));
  const recommendedCeoSalary = resolveRecommendedCeoSalary(boardData.ceoCompensationRecommendation);

  return (
    <div className="grid gap-8 lg:grid-cols-2">
      <div className="space-y-6">
        <DenseSection
          title={t("chairTitle")}
          help={boardHelp("chair")}
          meta={
            boardData.boardChairSeat !== null
              ? t("chairCurrent", { seat: boardData.boardChairSeat + 1 })
              : t("chairNone")
          }
        >
          <div className="pt-2">
            {seatedDirectors.length === 0 ? (
              <p className="text-body-sm text-muted">{t("chairNoSeated")}</p>
            ) : (
              <div
                role="group"
                aria-label={t("chairSelectAria")}
                className={`${PILL_TRACK} flex-wrap`}
              >
                {seatedDirectors.map((s) => {
                  const active = boardData.boardChairSeat === s.seat;
                  return (
                    <button
                      key={s.seat}
                      type="button"
                      aria-pressed={active}
                      onClick={() => onElectChair(s.seat)}
                      className={`h-7 px-2.5 text-body-sm ${pillClass(active)}`}
                    >
                      {t("seatLabel", { seat: s.seat + 1 })} · {s.directorName}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </DenseSection>

        <DenseSection title={t("dividendTitle")} help={boardHelp("dividendPolicy")}>
          <div className="space-y-3 pt-1">
            <KVList>
              <KVRow label={t("dividendCurrent")} value={`${boardData.dividendRecommendation}%`} />
            </KVList>
            <div className="flex flex-wrap items-end gap-2">
              <label className="w-40 text-body-sm text-muted">
                {t("dividendInputLabel")}
                <input
                  type="number"
                  min={0}
                  max={100}
                  step={0.5}
                  value={dividendRate}
                  onChange={(e) => setDividendRate(Number(e.target.value))}
                  className={`mt-1 ${BOARD_INPUT_CLASS}`}
                />
              </label>
              <SmallButton tone="primary" disabled={submittingDividend} onClick={onApproveDividend}>
                {submittingDividend ? t("submitting") : t("dividendSubmit")}
              </SmallButton>
            </div>
          </div>
        </DenseSection>

        <DenseSection title={t("ceoPayTitle")} help={boardHelp("ceoPay")}>
          <div className="space-y-3 pt-1">
            <KVList>
              <KVRow label={t("ceoPayCurrent")} value={money.fmt(boardData.ceoCompensation)} />
              {recommendedCeoSalary != null && (
                <KVRow label={t("ceoPayRecommended")} value={money.fmt(recommendedCeoSalary)} />
              )}
            </KVList>
            <div className="flex flex-wrap items-end gap-2">
              <label className="w-44 text-body-sm text-muted">
                {t("ceoPayInputLabel")}
                <input
                  type="number"
                  min={0}
                  step={500}
                  value={ceoSalary}
                  onChange={(e) => setCeoSalary(Number(e.target.value))}
                  className={`mt-1 ${BOARD_INPUT_CLASS}`}
                />
              </label>
              <SmallButton tone="primary" disabled={submittingCeoComp} onClick={onApproveCeoComp}>
                {submittingCeoComp ? t("submitting") : t("ceoPaySubmit")}
              </SmallButton>
            </div>
          </div>
        </DenseSection>
      </div>

      <div className="space-y-6">
        <DenseSection title={t("defensesTitle")} help={boardHelp("defense")}>
          <div className="space-y-4 pt-1">
            <div className="divide-y divide-card-border/60">
              <div className="flex items-center justify-between gap-3 py-2">
                <div className="min-w-0">
                  <div className="text-body-sm font-medium text-foreground">
                    {t("policyPoisonPill")}
                  </div>
                  <div className="text-body-sm text-muted">{t("poisonPillDesc")}</div>
                </div>
                <SmallButton
                  tone={poisonPillActive ? "danger" : "default"}
                  onClick={onTogglePoisonPill}
                >
                  {poisonPillActive ? t("deactivate") : t("activate")}
                </SmallButton>
              </div>

              <div className="flex items-center justify-between gap-3 py-2">
                <div className="min-w-0">
                  <div className="text-body-sm font-medium text-foreground">
                    {t("policyGoldenParachute")}
                  </div>
                  <div className="text-body-sm text-muted">{t("goldenParachuteDesc")}</div>
                </div>
                <SmallButton
                  tone={goldenParachute ? "danger" : "default"}
                  onClick={onToggleGoldenParachute}
                >
                  {goldenParachute ? t("disable") : t("enable")}
                </SmallButton>
              </div>
            </div>

            <div className="space-y-2 border-t border-card-border/60 pt-3">
              <KVList>
                <KVRow
                  label={t("policyDoInsurance")}
                  value={
                    boardData.doInsuranceCoverage > 0
                      ? money.fmt(boardData.doInsuranceCoverage)
                      : t("policyNone")
                  }
                />
                <KVRow label={t("doEstPremium")} value={money.fmt(boardData.doInsuranceCost)} />
              </KVList>
              <div className="flex flex-wrap items-end gap-2">
                <label className="w-44 text-body-sm text-muted">
                  {t("doCoverageLabel")}
                  <input
                    type="number"
                    min={0}
                    step={50000}
                    value={doCoverage}
                    onChange={(e) => setDoCoverage(Number(e.target.value))}
                    className={`mt-1 ${BOARD_INPUT_CLASS}`}
                  />
                </label>
                <SmallButton
                  tone="primary"
                  disabled={submittingInsurance}
                  onClick={onPurchaseInsurance}
                >
                  {submittingInsurance ? t("submitting") : t("doUpdate")}
                </SmallButton>
              </div>
            </div>
          </div>
        </DenseSection>

        <DenseSection
          title={t("observersTitle")}
          help={boardHelp("observers")}
          meta={String(boardData.observers.length)}
        >
          <div className="space-y-3 pt-1">
            {boardData.observers.length === 0 ? (
              <p className="text-body-sm text-muted">{t("observersEmpty")}</p>
            ) : (
              <div className="divide-y divide-card-border/60">
                {boardData.observers.map((obs) => (
                  <div
                    key={obs.characterId}
                    className="flex items-center justify-between gap-2 py-2"
                  >
                    <div className="min-w-0">
                      <span className="text-body-sm font-medium text-foreground">{obs.name}</span>
                      <span className="ml-2 font-mono text-body-sm tabular-nums text-muted">
                        {t("observerSharePct", { pct: formatScore(obs.sharesPct, 1) })}
                      </span>
                    </div>
                    <SmallButton tone="danger" onClick={() => onRemoveObserver(obs.characterId)}>
                      {t("remove")}
                    </SmallButton>
                  </div>
                ))}
              </div>
            )}

            <div className="space-y-2 border-t border-card-border/60 pt-3">
              <div className="text-body-sm font-semibold uppercase tracking-[0.08em] text-muted">
                {t("appointObserverTitle")}
              </div>
              <div className="flex flex-wrap items-end gap-2">
                <label className="min-w-[10rem] flex-1 text-body-sm text-muted">
                  {t("observerNameLabel")}
                  <input
                    type="text"
                    value={observerName}
                    onChange={(e) => setObserverName(e.target.value)}
                    className={`mt-1 ${BOARD_INPUT_CLASS}`}
                  />
                </label>
                <label className="w-40 text-body-sm text-muted">
                  {t("observerSharesLabel")}
                  <input
                    type="number"
                    min={1}
                    value={observerShares}
                    onChange={(e) => setObserverShares(Number(e.target.value))}
                    className={`mt-1 ${BOARD_INPUT_CLASS}`}
                  />
                </label>
                <SmallButton
                  tone="primary"
                  disabled={submittingObserver}
                  onClick={onAppointObserver}
                >
                  {submittingObserver ? t("submitting") : t("appoint")}
                </SmallButton>
              </div>
            </div>
          </div>
        </DenseSection>
      </div>
    </div>
  );
}
