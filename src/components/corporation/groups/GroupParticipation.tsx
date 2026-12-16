"use client";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Check } from "lucide-react";
import type { GroupManagementView } from "./useGroupManagement";

type Member = GroupManagementView["members"][number];

/**
 * Compact dark-themed receiving opt-in row for player-operated corporations
 * (parent corp or human-managed subsidiary). Uses a real `<input type="checkbox">`
 * underneath for native form/test semantics without bright browser chrome.
 */
export function GroupParticipation({
  data,
  member,
  busy,
  onChange,
  office = false,
}: {
  data: GroupManagementView;
  member: Member;
  busy: boolean;
  onChange: (enabled: boolean) => void;
  office?: boolean;
}) {
  const t = useTranslations("corporations.group");
  const independent = data.settings.supplyPolicy !== "members";
  if (independent && !office) return null;
  const disabled = busy || !member.canEdit || independent;
  const pending = member.effectiveTurn !== null && member.effectiveTurn > data.currentTurn;
  const checked = member.requested === true;

  const statusText =
    member.receiving === null
      ? t("private")
      : independent
        ? t("preferenceRetained")
        : pending
          ? t("pendingTurn", { turn: member.effectiveTurn ?? 0 })
          : member.receiving
            ? t("participating")
            : t("optedOut");

  const statusTone =
    member.receiving === true && !independent && !pending
      ? "text-success"
      : pending
        ? "text-warning"
        : "text-muted";

  const content = (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2.5">
      <div className="min-w-0 space-y-0.5">
        <div className="flex flex-wrap items-baseline gap-2">
          <span className="font-semibold text-foreground">{member.name}</span>
          <span className="text-body-sm text-muted">
            {t(member.isRoot ? "supplyUI.roleParent" : "supplyUI.rolePlayer")}
          </span>
          <span className={`text-body-sm ${statusTone}`}>· {statusText}</span>
        </div>
        {independent && <p className="text-body-sm text-muted">{t("participationUnavailable")}</p>}
        {pending && member.receiving !== null && !independent && (
          <p className="text-body-sm text-muted">
            {t("supplyUI.currentParticipation", {
              status: t(member.receiving ? "participating" : "optedOut"),
            })}
          </p>
        )}
        {!member.canEdit && <p className="text-body-sm text-muted">{t("ownCeoOnly")}</p>}
      </div>

      <div className="flex flex-wrap items-center gap-4">
        <label
          className={`inline-flex items-center gap-2 text-body-sm select-none ${
            disabled ? "cursor-not-allowed opacity-60" : "cursor-pointer text-foreground"
          }`}
        >
          <span className="relative inline-flex h-4 w-4 shrink-0 items-center justify-center">
            <input
              type="checkbox"
              disabled={disabled}
              checked={checked}
              onChange={(e) => onChange(e.target.checked)}
              className="peer sr-only"
            />
            <span
              aria-hidden="true"
              className={`inline-flex h-4 w-4 items-center justify-center rounded-[3px] border transition-colors peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-primary ${
                checked
                  ? "border-primary bg-primary text-white"
                  : "border-card-border bg-background peer-hover:border-muted"
              }`}
            >
              {checked && <Check size={11} strokeWidth={3} />}
            </span>
          </span>
          <span>{t("receiveSupply")}</span>
        </label>

        {!office && (
          <Link
            className="text-body-sm font-medium text-primary hover:underline"
            href={"/corporation/" + member.pathId + (member.canEdit ? "?tab=ceo" : "")}
          >
            {t(member.canEdit ? "supplyUI.ceoOffice" : "viewCorporation")}
          </Link>
        )}
      </div>
    </div>
  );

  if (office) {
    return (
      <section className="rounded-[var(--corp-rad,6px)] border border-card-border bg-card px-4 py-1">
        {content}
        <p className="border-t border-card-border/60 py-2 text-body-sm text-muted">
          {t("receivingOnly")}
        </p>
      </section>
    );
  }

  return content;
}
