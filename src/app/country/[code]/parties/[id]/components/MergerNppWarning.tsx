"use client";

import { useTranslations } from "next-intl";

/** The same permanent-deletion notice appears before proposing and on both ballots. */
export function MergerNppWarning() {
  const t = useTranslations("elections.mergerNppWarning");
  return (
    <aside
      role="note"
      aria-label={t("title")}
      className="rounded-lg border border-warning/40 bg-warning/10 p-3 space-y-2 text-body-sm"
    >
      <p className="font-semibold text-warning">{t("title")}</p>
      <p>{t("adjacency")}</p>
      <p>{t("priority")}</p>
      <p>{t("regional")}</p>
      <p>{t("national")}</p>
      <p>{t("selection")}</p>
      <p className="font-medium">{t("consequence")}</p>
    </aside>
  );
}
