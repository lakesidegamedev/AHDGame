"use client";

import { useState } from "react";
import { StateOrganizationTab } from "./StateOrganizationTab";
import { campaignPageHref } from "@/lib/campaignManager/links";

interface Props {
  activePresidentialCandidacy: {
    electionId: string;
    candidateId: string;
    campaignId: string;
  } | null;
}

type SubTab = "stateOrg" | "campaignManager";

const INELIGIBLE_TOOLTIP = "You are not in an eligible election";

export function PresidentialElectionPanel({ activePresidentialCandidacy }: Props) {
  const [sub, setSub] = useState<SubTab>("stateOrg");
  const cmDisabled = !activePresidentialCandidacy;

  return (
    <div>
      <nav
        className="mb-4 flex gap-1 overflow-x-auto border-b border-card-border text-body"
        role="tablist"
      >
        <button
          type="button"
          role="tab"
          aria-selected={sub === "stateOrg"}
          onClick={() => setSub("stateOrg")}
          className={`shrink-0 whitespace-nowrap border-b-2 px-3.5 py-2 font-medium transition-colors ${
            sub === "stateOrg"
              ? "border-primary text-foreground"
              : "border-transparent text-muted hover:border-card-border hover:text-foreground"
          }`}
        >
          Campaign presence
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={sub === "campaignManager"}
          aria-disabled={cmDisabled}
          disabled={cmDisabled}
          onClick={() => {
            if (!cmDisabled) setSub("campaignManager");
          }}
          title={cmDisabled ? INELIGIBLE_TOOLTIP : undefined}
          className={`shrink-0 whitespace-nowrap border-b-2 px-3.5 py-2 font-medium transition-colors ${
            cmDisabled
              ? "cursor-not-allowed border-transparent text-muted/45"
              : sub === "campaignManager"
                ? "border-primary text-foreground"
                : "border-transparent text-muted hover:border-card-border hover:text-foreground"
          }`}
        >
          Campaign manager
        </button>
      </nav>
      {sub === "stateOrg" && <StateOrganizationTab />}
      {sub === "campaignManager" && activePresidentialCandidacy && (
        <iframe
          src={campaignPageHref({
            campaignId: activePresidentialCandidacy.campaignId,
            embedded: true,
          })}
          className="h-[700px] w-full rounded border border-card-border"
          title="Campaign manager"
        />
      )}
    </div>
  );
}
