"use client";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { DenseSection, InlineStatus, SmallButton } from "../dense/DenseKit";
import { useGroupManagement } from "./useGroupManagement";
import { GroupParticipation } from "./GroupParticipation";

export function GroupSupplyOffice({ corpId }: { corpId: string }) {
  const t = useTranslations("corporations.group"),
    { data, error, busy, save } = useGroupManagement(corpId);
  if (!data)
    return error ? (
      <p role="alert" className="text-body text-error">
        {error}
      </p>
    ) : null;
  const member = data.members.find((m) => m.id === corpId || m.pathId === corpId);
  if (!member || member.operator === "npp") return null;
  return (
    <DenseSection
      id="ceo-group-supply"
      title={t(data.supplyEngineEnabled ? "participation" : "activeSupply.officeTitle")}
      actions={
        <Link
          className="text-body-sm font-medium text-foreground underline decoration-card-border underline-offset-2 hover:decoration-foreground"
          href={"/corporation/" + data.rootId + "/group#supply"}
        >
          {t("viewGroup")}
        </Link>
      }
    >
      <div className="space-y-3 pt-1">
        {data.supplyEngineEnabled && (
          <GroupParticipation
            data={data}
            member={member}
            busy={busy}
            office
            onChange={(enabled) => void save({ action: "participation", enabled })}
          />
        )}
        {member.direction && (
          <div className="space-y-2 border-t border-card-border/60 pt-3">
            <h3 className="text-body-lg font-semibold">{t("playerSuggestion")}</h3>
            <p className="text-body-sm">{t("objectives." + member.direction.objective)}</p>
            {!!member.direction.regions.length && (
              <p className="text-body-sm">
                {t("targetRegions", {
                  regions: member.direction.regions
                    .map((id) => data.regions.find((r) => r.id === id)?.name ?? id)
                    .join(", "),
                })}
              </p>
            )}
            <p className="text-body-sm text-muted">
              {t("directionUI." + member.direction.response)}
            </p>
            <p className="text-body-sm text-muted">{t("directionNote")}</p>
            {member.canEdit && (
              <div className="flex flex-wrap gap-2">
                {["acknowledged", "declined"].map((response) => (
                  <SmallButton
                    key={response}
                    disabled={busy}
                    onClick={() =>
                      void save({
                        action: "respond",
                        response: response as "acknowledged" | "declined",
                        revision: member.direction!.revision,
                      })
                    }
                  >
                    {t(response)}
                  </SmallButton>
                ))}
              </div>
            )}
          </div>
        )}
        {!data.supplyEngineEnabled && (
          <p className="text-body-sm text-muted">
            {t(data.internalSupplyEnabled ? "activeSupply.office" : "activeSupply.unavailable")}
          </p>
        )}
        <InlineStatus message={error ?? undefined} tone="error" />
      </div>
    </DenseSection>
  );
}
