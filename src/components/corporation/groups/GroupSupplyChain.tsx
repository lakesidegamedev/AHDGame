"use client";
import { useState } from "react";
import { useTranslations } from "next-intl";
import { Network } from "lucide-react";
import { DenseSection, SmallButton } from "../dense/DenseKit";
import { NoticeStrip } from "../ledger/NoticeStrip";
import InternalSupplyPanel from "../InternalSupplyPanel";
import SupplyAgreementsSection from "../SupplyAgreementsSection";
import { SUPPLY_AGREEMENT_PRICE_BAND } from "@/lib/db/types/supplyAgreement";
import type { GroupSupplyPolicy } from "@/lib/corporations/groups/managementTypes";
import { GroupSupplyConnections } from "./GroupSupplyConnections";
import { GroupSupplyForecast } from "./GroupSupplyForecast";
import { GroupParticipation } from "./GroupParticipation";
import type { GroupManagementView, useGroupManagement } from "./useGroupManagement";

const SELECT_CLS =
  "mt-1 block h-7 max-w-full rounded-[calc(var(--corp-rad,6px)-2px)] border border-card-border bg-background px-2 text-body-sm text-foreground";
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
  const agreements = (
    <>
      {data.supplyAgreementsEnabled && (
        <DenseSection
          title={t("agreementsTitle")}
          meta={t("agreementsNote", { percent: Math.round(SUPPLY_AGREEMENT_PRICE_BAND * 100) })}
        >
          <div className="space-y-3 pt-2">
            {agreementMember ? (
              <>
                <label className="block text-body-sm text-muted">
                  {t("agreementsCorporation")}
                  <select
                    className={SELECT_CLS}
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
                <SupplyAgreementsSection key={agreementMember.id} corpId={agreementMember.id} />
              </>
            ) : (
              <p className="text-body-sm text-muted">{t("agreementsCeoOnly")}</p>
            )}
          </div>
        </DenseSection>
      )}
    </>
  );
  if (!data.supplyEngineEnabled)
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
  return (
    <div className="space-y-5">
      <div className="space-y-3">
        <h2 className="text-heading font-semibold">{t("supplyTitle")}</h2>
        <p className="text-body text-muted">{t("marketPrice")}</p>
        <p className="text-body-sm text-muted">
          {t("supplyUI.currentPolicy", { policy: t("policies." + data.settings.supplyPolicy) })}
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          {(["independent", "members"] as const).map((option) => (
            <button
              className={`flex items-center gap-3 rounded-xl border p-5 text-left font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-info ${policy === option ? "border-gold bg-gold/5 text-foreground" : "border-card-border bg-card text-muted enabled:hover:bg-card-elevated"}`}
              key={option}
              aria-label={t("policies." + option)}
              disabled={busy || !data.canManage}
              aria-pressed={policy === option}
              onClick={() => setDraft({ base: data.settings.supplyPolicy, value: option })}
            >
              <Network
                size={20}
                className={policy === option ? "text-gold" : "text-muted"}
                aria-hidden="true"
              />
              <span>
                <span className="block">{t("policies." + option)}</span>
                <span className="mt-1 block text-body-sm font-normal text-muted">
                  {t("supplyUI.description." + option)}
                </span>
              </span>
            </button>
          ))}
        </div>
      </div>
      {changed && (
        <div className="flex flex-wrap items-center gap-2 rounded-[var(--corp-rad,6px)] border border-gold/40 bg-gold/5 px-3.5 py-2.5 text-body-sm">
          <p className="flex-1">{t("supplyUI.previewNote")}</p>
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
      )}
      {!data.supplyEngineEnabled && (
        <p className="rounded-lg border border-info/25 bg-info/5 p-4 text-body text-muted">
          {t("enginePending")}
        </p>
      )}
      {policy === "members" && data.settings.supplyPolicy === "members" && (
        <>
          <section className="rounded-xl border border-card-border bg-card p-5 space-y-3">
            <label className="block text-body">
              {t("chainDiscount")}
              <select
                className="block mt-2 rounded border border-card-border bg-card p-2"
                aria-label={t("chainDiscount")}
                value={data.settings.supplyDiscount ?? 0}
                disabled={busy || !data.canManage}
                onChange={(e) =>
                  void save({ action: "discount", discount: Number(e.target.value) })
                }
              >
                {[
                  ...new Set([
                    ...Array.from(
                      { length: Math.round((SUPPLY_AGREEMENT_PRICE_BAND * 100) / 5) + 1 },
                      (_, i) => (i * 5) / 100
                    ),
                    data.settings.supplyDiscount ?? 0,
                  ]),
                ]
                  .sort((a, b) => a - b)
                  .map((discount) => (
                    <option key={discount} value={discount}>
                      {t("chainDiscountValue", {
                        percent: Number((discount * 100).toFixed(4)),
                        price: Number(((1 - discount) * 100).toFixed(4)),
                      })}
                    </option>
                  ))}
              </select>
            </label>
            <p className="text-body-sm text-muted">{t("chainDiscountNote")}</p>
          </section>
          <div>
            <h3 className="font-semibold">{t("participation")}</h3>
            <p className="mt-1 text-body text-muted">{t("supplyUI.participationHelp")}</p>
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            {data.members
              .filter((m) => m.operator === "player")
              .map((m) => (
                <GroupParticipation
                  key={m.id}
                  data={data}
                  member={m}
                  busy={busy}
                  onChange={(enabled) => void save({ action: "participation", enabled }, m.id)}
                />
              ))}
          </div>
        </>
      )}
      <aside className="rounded-lg border border-info/25 bg-info/5 p-4 text-body">
        <h3 className="font-semibold">{t("supplyUI.guardrails")}</h3>
        <p className="mt-1 text-muted">{t("supplySafeguards")}</p>
      </aside>
      {policy === "members" && data.settings.supplyPolicy !== "members" && (
        <p className="text-body text-muted">{t("supplyUI.applyFirst")}</p>
      )}
      <GroupSupplyForecast data={data} policy={policy} />
      <GroupSupplyConnections data={data} />
      <p className="text-body text-muted">{t("supplyUI.noAutomaticPlayerSupply")}</p>
      <DenseSection title={t("supplyUI.assumptions")}>
        <div className="space-y-1.5 pt-2 text-body-sm text-muted">
          <p>{t("forecastAssumptions")}</p>
          <p>{t("supplyUI.noScenario")}</p>
        </div>
      </DenseSection>
      {agreements}
    </div>
  );
}
