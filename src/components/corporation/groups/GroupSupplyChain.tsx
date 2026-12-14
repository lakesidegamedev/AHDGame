"use client";
import { useState } from "react";
import { useTranslations } from "next-intl";
import { PILL_TRACK, pillClass } from "@/components/ui/selectedState";
import { DenseSection, SmallButton } from "../dense/DenseKit";
import { NoticeStrip } from "../ledger/NoticeStrip";
import InternalSupplyPanel from "../InternalSupplyPanel";
import SupplyAgreementsSection from "../SupplyAgreementsSection";
import { SUPPLY_AGREEMENT_PRICE_BAND } from "@/lib/db/types/supplyAgreement";
import type { GroupSupplyPolicy } from "@/lib/corporations/groups/managementTypes";
import { GroupSupplyConnections } from "./GroupSupplyConnections";
import { GroupSupplyForecast } from "./GroupSupplyForecast";
import { GroupParticipation } from "./GroupParticipation";
import { GroupFundedSupplySection } from "./GroupFundedSupplySection";
import type { GroupManagementView, useGroupManagement } from "./useGroupManagement";

const GROUP_DISCOUNT_PRESETS = [0, 0.05, 0.1, 0.15, 0.2, 0.25, 0.35, 0.5, 0.75, 1] as const;

const SELECT_CLS =
  "h-8 max-w-full rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border bg-background px-2.5 text-body-sm text-foreground focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-60";

export function GroupSupplyChain({
  data,
  busy,
  save,
}: {
  data: GroupManagementView;
  busy: boolean;
  save: ReturnType<typeof useGroupManagement>["save"];
}) {
  const t = useTranslations("corporations.group");
  const [agreementCorpId, setAgreementCorpId] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ base: GroupSupplyPolicy; value: GroupSupplyPolicy } | null>(
    null
  );
  const policy =
    draft?.base === data.settings.supplyPolicy ? draft.value : data.settings.supplyPolicy;
  const changed = policy !== data.settings.supplyPolicy;
  const agreementMembers = data.members.filter((m) => m.canEdit);
  const agreementMember =
    agreementMembers.find((m) => m.id === agreementCorpId) ?? agreementMembers[0];
  const playerMembers = data.members.filter((m) => m.operator === "player");

  const agreements = data.supplyAgreementsEnabled ? (
    <DenseSection
      title={t("agreementsTitle")}
      actions={
        agreementMember ? (
          <label className="flex items-center gap-2 text-body-sm text-muted">
            <span>{t("agreementsCorporation")}</span>
            <select
              aria-label={t("agreementsCorporation")}
              className="h-7 max-w-full rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border bg-background px-2 text-body-sm text-foreground"
              value={agreementMember.id}
              onChange={(e) => setAgreementCorpId(e.target.value)}
            >
              {agreementMembers.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </label>
        ) : undefined
      }
    >
      <div className="space-y-3 pt-2">
        <p className="text-body-sm text-muted">
          {t("agreementsNote", { percent: Math.round(SUPPLY_AGREEMENT_PRICE_BAND * 100) })}
        </p>
        {agreementMember ? (
          <SupplyAgreementsSection key={agreementMember.id} corpId={agreementMember.id} />
        ) : (
          <p className="text-body-sm text-muted">{t("agreementsCeoOnly")}</p>
        )}
      </div>
    </DenseSection>
  ) : null;

  if (!data.supplyEngineEnabled) {
    return (
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-card-border pb-3">
          <h2 className="text-heading font-semibold text-foreground">{t("supplyTitle")}</h2>
          {agreementMember && (
            <label className="flex items-center gap-2 text-body-sm text-muted">
              <span>{t("activeSupply.corporation")}</span>
              <select
                aria-label={t("activeSupply.corporation")}
                className="h-7 max-w-full rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border bg-background px-2 text-body-sm text-foreground"
                value={agreementMember.id}
                onChange={(e) => setAgreementCorpId(e.target.value)}
              >
                {agreementMembers.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        <NoticeStrip tone="info" tag="SUPPLY">
          <strong className="text-foreground">
            {t(data.internalSupplyEnabled ? "activeSupply.title" : "activeSupply.unavailable")}
          </strong>{" "}
          <span className="text-muted">{t("activeSupply.note")}</span>
        </NoticeStrip>
        <p className="text-body-sm text-muted">{t("activeSupply.selectorHelp")}</p>
        {agreementMember ? (
          <InternalSupplyPanel key={agreementMember.id} corpId={agreementMember.id} />
        ) : (
          <p className="text-body-sm text-muted">{t("ownCeoOnly")}</p>
        )}
        <p className="text-body-sm text-muted">{t("activeSupply.limits")}</p>
        {agreements}
      </div>
    );
  }

  const membersActive = policy === "members" && data.settings.supplyPolicy === "members";

  return (
    <div className="space-y-5">
      {/* Compact Ledger Header + Inline Policy & Pricing Controls */}
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-3 border-b border-card-border pb-3">
        <div className="min-w-0">
          <h2 className="text-heading font-semibold text-foreground">{t("supplyTitle")}</h2>
          <p className="mt-0.5 text-body-sm text-muted">{t("supplySubtitle")}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className={PILL_TRACK} role="group" aria-label={t("supplyTitle")}>
            {(["independent", "members"] as const).map((option) => (
              <button
                key={option}
                type="button"
                aria-label={t("policies." + option)}
                disabled={busy || !data.canManage}
                aria-pressed={policy === option}
                className={`px-2.5 py-1 text-body-sm disabled:cursor-not-allowed disabled:opacity-60 ${pillClass(policy === option)}`}
                onClick={() => setDraft({ base: data.settings.supplyPolicy, value: option })}
              >
                {t("policies." + option)}
              </button>
            ))}
          </div>

          {membersActive && (
            <select
              className={SELECT_CLS}
              aria-label={t("chainDiscount")}
              title={t(
                data.fundedGroupSupplyEnabled ? "chainDiscountNoteFunded" : "chainDiscountNote"
              )}
              value={data.settings.supplyDiscount ?? 0}
              disabled={busy || !data.canManage}
              onChange={(e) => void save({ action: "discount", discount: Number(e.target.value) })}
            >
              {[...new Set([...GROUP_DISCOUNT_PRESETS, data.settings.supplyDiscount ?? 0])]
                .sort((a, b) => a - b)
                .map((discount) => (
                  <option key={discount} value={discount}>
                    {discount >= 1
                      ? t("chainDiscountFree")
                      : t("chainDiscountValue", {
                          percent: Math.round(discount * 10000) / 100,
                          price: Math.round((1 - discount) * 10000) / 100,
                        })}
                  </option>
                ))}
            </select>
          )}
        </div>
      </div>

      {/* Slim confirmation bar only when previewing a policy change */}
      {changed && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--corp-rad,6px)] border border-gold/40 bg-gold/5 px-3.5 py-2 text-body-sm">
          <p className="text-foreground">
            {t("supplyUI.previewNote")}{" "}
            {policy === "members" && data.settings.supplyPolicy !== "members" && (
              <span className="text-muted">{t("supplyUI.applyFirst")}</span>
            )}
          </p>
          <div className="flex items-center gap-2">
            <SmallButton
              tone="primary"
              disabled={busy || !data.canManage}
              onClick={async () => {
                if (await save({ action: "policy", policy })) setDraft(null);
              }}
            >
              {t("supplyUI.apply", { policy: t("policies." + policy) })}
            </SmallButton>
            <SmallButton disabled={busy} onClick={() => setDraft(null)}>
              {t("directionUI.cancel")}
            </SmallButton>
          </div>
        </div>
      )}

      {/* Primary Data First: Settled Funded Group Supply OR Classic Forecast */}
      {data.fundedGroupSupplyEnabled ? (
        <GroupFundedSupplySection data={data} />
      ) : (
        <>
          <GroupSupplyForecast data={data} policy={policy} />
          <GroupSupplyConnections data={data} />
          <DenseSection title={t("supplyUI.assumptions")}>
            <div className="space-y-1 pt-2 text-body-sm text-muted">
              <p>{t("supplyUI.noAutomaticPlayerSupply")}</p>
              <p>{t("forecastAssumptions")}</p>
              <p>{t("supplyUI.noScenario")}</p>
            </div>
          </DenseSection>
        </>
      )}

      {/* Compact Player Receiving Opt-In Roster */}
      {membersActive && playerMembers.length > 0 && (
        <DenseSection title={t("participation")} meta={t("receivingOnly")}>
          <div className="divide-y divide-card-border/70">
            {playerMembers.map((m) => (
              <GroupParticipation
                key={m.id}
                data={data}
                member={m}
                busy={busy}
                onChange={(enabled) => void save({ action: "participation", enabled }, m.id)}
              />
            ))}
          </div>
        </DenseSection>
      )}

      {agreements}

      {/* Quiet 1-line Ledger footnote matching #directions */}
      <p className="border-t border-card-border/60 pt-3 text-body-sm text-muted">
        <strong className="font-medium text-foreground">{t("supplyUI.guardrails")}:</strong>{" "}
        {t("supplySafeguards")}
      </p>
    </div>
  );
}
