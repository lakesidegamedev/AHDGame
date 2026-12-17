"use client";

import { useEffect, useState, type ComponentProps } from "react";
import { AntitrustCourtPanel } from "@/components/corporation/AntitrustCourtPanel";
import { apiErrorText } from "@/lib/errors/catalog";

type DocketPayload = Pick<
  ComponentProps<typeof AntitrustCourtPanel>,
  "eligiblePairs" | "cases" | "canFile" | "canVote"
>;

const courtCasesUrl = "/api/country/US/scotus/cases";

async function loadDocket(signal?: AbortSignal): Promise<DocketPayload> {
  const response = await fetch(`${courtCasesUrl}?view=antitrust`, { signal });
  if (!response.ok) throw new Error("Corporate cases could not be loaded.");
  return response.json();
}

export function AntitrustCourtDocket() {
  const [docket, setDocket] = useState<DocketPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void loadDocket(controller.signal).then(
      (data) => {
        if (controller.signal.aborted) return;
        setDocket(data);
        setError(null);
      },
      () => {
        if (!controller.signal.aborted) setError("Corporate cases could not be loaded.");
      }
    );
    return () => controller.abort();
  }, [revision]);

  async function submit(action: Record<string, string>) {
    const response = await fetch(courtCasesUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(action),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => null);
      throw new Error(apiErrorText(data, "The court action could not be recorded."));
    }
    setRevision((value) => value + 1);
  }

  return (
    <>
      {error && (
        <p role="alert" className="text-body-sm text-error">
          {error}
        </p>
      )}
      {docket && (
        <AntitrustCourtPanel
          {...docket}
          onFile={({ respondentId, targetId }) =>
            submit({ action: "file", respondentId, targetId })
          }
          onVote={(caseId, vote) => submit({ action: "vote", caseId, vote })}
        />
      )}
    </>
  );
}
