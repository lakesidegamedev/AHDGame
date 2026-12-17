"use client";

import { useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { CommissionSurveyModal } from "@/components/extraction/CommissionSurveyModal";
import { ProspectingSurveyList } from "@/components/extraction/ProspectingSurveyList";
import { PILL_TRACK, pillClass } from "@/components/ui/selectedState";
import { useProspectingSurveys } from "@/hooks/useProspectingSurveys";
import { useGameTurnStatus } from "@/hooks/useGameEvents";

type SurveyScope = "federal" | "all";

interface GeologicalSurveyPanelProps {
  countryId: string;
  canAct: boolean;
  stateOptions: { id: string; name: string }[];
}

/**
 * National geological survey funding — Treasury-tab action for the finance
 * minister (or, on the presidential executive surface, the head of state).
 * POST /api/prospecting/government {countryId, stateId, resource, level:"national"}.
 * Rendered only when gameConfig.prospectingEnabled (caller gates mounting).
 */
export function GeologicalSurveyPanel({
  countryId,
  canAct,
  stateOptions,
}: GeologicalSurveyPanelProps) {
  const t = useTranslations("corporations.prospecting");
  const [showModal, setShowModal] = useState(false);
  const [scope, setScope] = useState<SurveyScope>("federal");
  const gameTurn = useGameTurnStatus();
  const {
    surveys = [],
    mySurveys = [],
    currentTurn: surveyCurrentTurn = null,
    loading,
    refresh,
  } = useProspectingSurveys({ countryId, includeMine: true });

  const stateLabels = useMemo(
    () => Object.fromEntries(stateOptions.map((s) => [s.id, s.name])),
    [stateOptions]
  );
  const mySurveyIds = useMemo(() => new Set(mySurveys.map((s) => s._id)), [mySurveys]);

  const federalSurveys = useMemo(
    () => surveys.filter((s) => s.initiatorType === "national_government"),
    [surveys]
  );
  const activeFederalCount = useMemo(
    () => federalSurveys.filter((s) => s.status === "active").length,
    [federalSurveys]
  );
  const activeAllCount = useMemo(
    () => surveys.filter((s) => s.status === "active").length,
    [surveys]
  );

  const visibleSurveys = scope === "federal" ? federalSurveys : surveys;
  const showEmptyFederalAction =
    !loading && scope === "federal" && federalSurveys.length === 0 && surveys.length > 0;

  return (
    <section className="rounded-xl border border-card-border bg-card p-5 shadow-sm">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-heading font-semibold">{t("treasuryTitle")}</h2>
        <div className="flex flex-wrap items-center gap-2">
          <div role="tablist" aria-label={t("treasuryScopeAria")} className={PILL_TRACK}>
            <button
              type="button"
              role="tab"
              aria-selected={scope === "federal"}
              onClick={() => setScope("federal")}
              className={`${pillClass(scope === "federal")} px-3 py-1 text-body-sm font-medium`}
            >
              {t("treasuryFilterFederal", { count: activeFederalCount })}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={scope === "all"}
              onClick={() => setScope("all")}
              className={`${pillClass(scope === "all")} px-3 py-1 text-body-sm font-medium`}
            >
              {t("treasuryFilterAll", { count: activeAllCount })}
            </button>
          </div>
          {canAct && stateOptions.length > 0 && (
            <button
              type="button"
              onClick={() => setShowModal(true)}
              className="rounded-lg bg-primary px-4 py-2 text-body font-medium text-primary-foreground hover:bg-primary-dark transition-colors"
            >
              {t("treasuryFundButton")}
            </button>
          )}
        </div>
      </div>
      <p className="mb-4 text-body text-muted">{t("treasuryDescription")}</p>

      {showEmptyFederalAction ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-card-border bg-background/50 px-3.5 py-3 text-body-sm text-muted">
          <span>{t("treasuryEmptyFederal")}</span>
          <button
            type="button"
            onClick={() => setScope("all")}
            className="rounded-md border border-card-border bg-card px-2.5 py-1 text-body-sm font-medium text-foreground transition-colors hover:border-primary/40 hover:text-primary"
          >
            {t("treasuryShowAllAction", { count: activeAllCount })}
          </button>
        </div>
      ) : (
        <ProspectingSurveyList
          surveys={visibleSurveys}
          currentTurn={surveyCurrentTurn ?? gameTurn?.currentTurn ?? 0}
          loading={loading}
          showState
          stateLabels={stateLabels}
          mySurveyIds={mySurveyIds}
          emptyMessage={scope === "federal" ? t("treasuryEmptyFederal") : undefined}
        />
      )}

      {canAct && showModal && (
        <CommissionSurveyModal
          level="national"
          countryId={countryId}
          stateOptions={stateOptions}
          onClose={() => setShowModal(false)}
          onLaunched={() => {
            setShowModal(false);
            refresh();
          }}
        />
      )}
    </section>
  );
}
