"use client";

import { useState } from "react";
import Link from "next/link";
import type { CrossPressureForces } from "@/lib/db/types/nppVotePrediction";
import { CrossPressureForceBar } from "@/components/CrossPressureForceBar";
import { toneBg, toneBorder, toneText, type Tone } from "@/lib/ui/tone";
import { SectionHeader } from "@/app/profile/components/ProfileMeters";
import { PROFILE_LINK_CLASS } from "@/app/profile/components/profileStyles";

export interface NppVoteRecordItem {
  id: string;
  billTitle: string;
  billHref: string;
  scopeLabel: "Federal" | "Regional";
  statusLabel: string;
  isOpenVote: boolean;
  turnLabel: string;
  relativeTiming: string | null;
  gameMonth: string | null;
  voteLabel: string;
  voteTone: Tone;
  governorOutreach: boolean;
  forces: CrossPressureForces;
  donorsPlainText: string | null;
  expandByDefault: boolean;
}

export function NppVoteRecordList({
  items,
  hasActiveOutlook,
}: {
  items: NppVoteRecordItem[];
  hasActiveOutlook: boolean;
}) {
  const defaultExpanded = items.find((item) => item.expandByDefault)?.id ?? null;
  const [expandedId, setExpandedId] = useState<string | null>(defaultExpanded);

  const toggle = (id: string) => {
    setExpandedId((prev) => (prev === id ? null : id));
  };

  return (
    <section>
      <SectionHeader>
        {hasActiveOutlook ? "Current vote & legislative record" : "Legislative voting record"}
      </SectionHeader>
      <div className="divide-y divide-card-border/60 rounded-xl border border-card-border bg-card">
        {items.map((item) => {
          const isExpanded = expandedId === item.id;
          const timingParts = [item.turnLabel, item.relativeTiming, item.gameMonth].filter(Boolean);
          return (
            <div key={item.id} className="p-4 sm:px-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Link
                      href={item.billHref}
                      className={`text-body font-semibold ${PROFILE_LINK_CLASS}`}
                    >
                      {item.billTitle}
                    </Link>
                    {item.isOpenVote && (
                      <span className="rounded-full border border-primary/40 bg-primary/10 px-2 py-0.5 text-body-sm font-medium text-primary">
                        Active vote
                      </span>
                    )}
                  </div>
                  <p className="text-body-sm text-muted">
                    {item.scopeLabel} · {item.statusLabel} · {timingParts.join(" · ")}
                    {item.governorOutreach ? " · Swayed by outreach" : ""}
                  </p>
                </div>

                <div className="flex shrink-0 items-center gap-2.5">
                  <span
                    className={`rounded-full border px-2.5 py-0.5 text-body-sm font-semibold ${toneBorder(item.voteTone)} ${toneBg(item.voteTone)} ${toneText(item.voteTone)}`}
                  >
                    {item.voteLabel}
                  </span>
                  <button
                    type="button"
                    aria-expanded={isExpanded}
                    onClick={() => toggle(item.id)}
                    className="rounded-md border border-card-border px-2.5 py-1 text-body-sm font-medium text-muted transition-colors hover:bg-card-elevated hover:text-foreground"
                  >
                    {isExpanded ? "Hide factors" : "Why?"}
                  </button>
                </div>
              </div>

              {isExpanded && (
                <div className="mt-4 space-y-3 border-t border-card-border/60 pt-4">
                  <CrossPressureForceBar forces={item.forces} />
                  {item.donorsPlainText && (
                    <p className="text-body-sm text-muted">{item.donorsPlainText}</p>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
