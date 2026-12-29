"use client";

import { useTranslations } from "next-intl";
import {
  EUROPEAN_TREATIES,
  EUROPEAN_TREATY_IDS,
  TREATY_BLOCS,
  TREATY_DECISION_TURNS,
  accessionConsents,
  type IntegrationLadder,
} from "@/lib/internationalOrganizations/europeanIntegration/rules/integrationLadder";
import { useEntityName } from "../useEntityName";

/** Every European treaty in the order they build on each other, and who has answered. */
export function EuropeanTreatiesPanel({
  ladder,
  currentTurn,
}: {
  ladder: IntegrationLadder;
  currentTurn: number;
}) {
  const t = useTranslations("worldOrganizations.treaties");
  const nameOf = useEntityName();
  return (
    <section
      aria-labelledby="european-treaties-heading"
      className="rounded-xl border border-card-border bg-card p-4"
    >
      <h2 id="european-treaties-heading" className="text-heading font-semibold">
        {t("title")}
      </h2>
      <p className="mt-1 max-w-3xl text-body text-muted">{t("description")}</p>
      {TREATY_BLOCS.map((bloc) => (
        <div key={bloc} className="mt-4">
          <h3 className="text-body-lg font-semibold text-muted">{t(`blocs.${bloc}`)}</h3>
          <ol className="divide-y divide-card-border">
            {EUROPEAN_TREATY_IDS.filter((id) => EUROPEAN_TREATIES[id].bloc === bloc).map((id) => {
              const record = ladder[id];
              return (
                <li key={id} className="py-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                    <h4 className="text-body-lg font-semibold">{t(`names.${id}`)}</h4>
                    <span className="text-body text-muted">
                      {t(`status.${record?.status ?? "unopened"}`)}
                    </span>
                  </div>
                  <p className="mt-1 text-body text-muted">{t(`effects.${id}`)}</p>
                  {record?.status === "open" && (
                    <>
                      <p className="mt-1 text-body text-muted">
                        {t("deadline", {
                          turns: Math.max(
                            0,
                            record.openedTurn + TREATY_DECISION_TURNS - currentTurn
                          ),
                        })}
                      </p>
                      <ul className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-body">
                        {record.parties.map((party) => {
                          const decision = record.decisions[party];
                          return (
                            <li key={party}>
                              <span className="font-medium">{nameOf(party)}</span>{" "}
                              <span className="text-muted">
                                {t(
                                  `answers.${!decision ? "pending" : decision.approved ? "approved" : "rejected"}`
                                )}
                              </span>
                            </li>
                          );
                        })}
                      </ul>
                    </>
                  )}
                  {record?.status === "in_force" && (
                    <p className="mt-1 text-body">
                      <span className="text-muted">{t("members")}</span>{" "}
                      {record.parties.map(nameOf).join(", ")}
                    </p>
                  )}
                  {record?.application && (
                    <p className="mt-1 text-body">
                      {t("application", {
                        country: nameOf(record.application.countryId),
                        agreed: Object.values(record.application.decisions).filter(
                          (d) => d.approved
                        ).length,
                        needed: accessionConsents(ladder, id, record.application.countryId).length,
                        turns: Math.max(
                          0,
                          record.application.openedTurn + TREATY_DECISION_TURNS - currentTurn
                        ),
                      })}
                    </p>
                  )}
                </li>
              );
            })}
          </ol>
        </div>
      ))}
    </section>
  );
}
