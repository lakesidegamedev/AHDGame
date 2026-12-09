"use client";
import { useEffect, useState } from "react";
import { useFormatter, useTranslations } from "next-intl";

type Position = {
  id: string;
  nppName: string;
  candidateName: string;
  createdAt: string;
  stance: "support" | "oppose";
};
export function PublicPositions({ electionId }: { electionId: string }) {
  const t = useTranslations("elections.publicPositions");
  const format = useFormatter();
  const [result, setResult] = useState<{ electionId: string; positions: Position[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/elections/${electionId}/results?view=public-positions`, {
      signal: controller.signal,
    })
      .then((response) => {
        if (!response.ok) throw new Error("Positions unavailable");
        return response.json();
      })
      .then((body) => {
        if (body) setResult({ electionId, positions: body.positions });
      })
      .catch(() => {
        if (!controller.signal.aborted) setError(electionId);
      });
    return () => controller.abort();
  }, [electionId]);
  if (error === electionId) return <p className="text-body-sm text-error">{t("unavailable")}</p>;
  const positions = result?.electionId === electionId ? result.positions : [];
  if (!positions.length) return null;
  return (
    <section>
      <h3 className="text-body-lg font-semibold">{t("title")}</h3>
      <ul>
        {positions.map((position) => (
          <li className="text-body" key={position.id}>
            {t(position.stance, { npp: position.nppName, candidate: position.candidateName })}{" "}
            <time className="text-body-sm text-muted" dateTime={position.createdAt}>
              {format.dateTime(new Date(position.createdAt), {
                dateStyle: "medium",
                timeStyle: "short",
              })}
            </time>
          </li>
        ))}
      </ul>
    </section>
  );
}
