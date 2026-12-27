"use client";

import {
  DEFAULT_PAC_MAX_CONTRIBUTION_ANCHOR,
  DEFAULT_PAC_MIN_CONTRIBUTION_ANCHOR,
  PAC_CONTRIBUTION_ANCHOR_MAX,
  PAC_CONTRIBUTION_ANCHOR_MIN,
  type PacContributionLawProvisionInput,
} from "@/lib/pacs/rules/contributionLaws";

export interface PacContributionLawDraft {
  include: boolean;
  minContributionAnchor: number;
  maxContributionAnchor: number;
  enableCycleCap: boolean;
  perCycleContributionCapAnchor: number;
  allowPersonalPacContributions: boolean;
  allowCampaignFundPacContributions: boolean;
  allowCorporatePacContributions: boolean;
}

export const DEFAULT_PAC_CONTRIBUTION_LAW_DRAFT: PacContributionLawDraft = {
  include: false,
  minContributionAnchor: DEFAULT_PAC_MIN_CONTRIBUTION_ANCHOR,
  maxContributionAnchor: DEFAULT_PAC_MAX_CONTRIBUTION_ANCHOR,
  enableCycleCap: false,
  perCycleContributionCapAnchor: 500_000,
  allowPersonalPacContributions: true,
  allowCampaignFundPacContributions: true,
  allowCorporatePacContributions: true,
};

export function toPacContributionLawProvision(
  draft: PacContributionLawDraft
): PacContributionLawProvisionInput {
  return {
    type: "pac_contribution_law",
    minContributionAnchor: Math.round(draft.minContributionAnchor),
    maxContributionAnchor: Math.round(draft.maxContributionAnchor),
    perCycleContributionCapAnchor: draft.enableCycleCap
      ? Math.round(draft.perCycleContributionCapAnchor)
      : null,
    allowPersonalPacContributions: draft.allowPersonalPacContributions,
    allowCampaignFundPacContributions: draft.allowCampaignFundPacContributions,
    allowCorporatePacContributions: draft.allowCorporatePacContributions,
  };
}

export function PacContributionLawEditor({
  value,
  onChange,
}: {
  value: PacContributionLawDraft;
  onChange: (next: PacContributionLawDraft) => void;
}) {
  return (
    <div className="mt-3 space-y-3 rounded-lg border border-dashed border-primary/35 bg-primary/5 p-3">
      <p className="text-body-sm font-medium text-muted">
        PAC &amp; campaign-finance contribution law (optional)
      </p>
      <label className="flex cursor-pointer items-center gap-2 text-body-sm text-muted">
        <input
          type="checkbox"
          checked={value.include}
          onChange={(e) => onChange({ ...value, include: e.target.checked })}
          className="rounded"
        />
        Legislate national PAC contribution caps &amp; legal funding sources
      </label>

      {value.include && (
        <div className="space-y-3 pt-1">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-body-sm text-muted">
              Minimum single gift (anchors)
              <input
                type="number"
                min={PAC_CONTRIBUTION_ANCHOR_MIN}
                max={PAC_CONTRIBUTION_ANCHOR_MAX}
                value={value.minContributionAnchor}
                onChange={(e) =>
                  onChange({
                    ...value,
                    minContributionAnchor: Number(e.target.value) || PAC_CONTRIBUTION_ANCHOR_MIN,
                  })
                }
                className="mt-1 w-full rounded-lg border border-card-border bg-card px-2.5 py-1.5 font-mono text-body-sm text-foreground"
              />
            </label>
            <label className="text-body-sm text-muted">
              Maximum single gift (anchors)
              <input
                type="number"
                min={PAC_CONTRIBUTION_ANCHOR_MIN}
                max={PAC_CONTRIBUTION_ANCHOR_MAX}
                value={value.maxContributionAnchor}
                onChange={(e) =>
                  onChange({
                    ...value,
                    maxContributionAnchor: Number(e.target.value) || PAC_CONTRIBUTION_ANCHOR_MIN,
                  })
                }
                className="mt-1 w-full rounded-lg border border-card-border bg-card px-2.5 py-1.5 font-mono text-body-sm text-foreground"
              />
            </label>
          </div>

          <div className="space-y-2">
            <label className="flex cursor-pointer items-center gap-2 text-body-sm text-muted">
              <input
                type="checkbox"
                checked={value.enableCycleCap}
                onChange={(e) => onChange({ ...value, enableCycleCap: e.target.checked })}
                className="rounded"
              />
              Enforce rolling 96-turn per-cycle contribution cap
            </label>
            {value.enableCycleCap && (
              <label className="block text-body-sm text-muted">
                Per-cycle cap per donor (anchors)
                <input
                  type="number"
                  min={value.maxContributionAnchor}
                  max={PAC_CONTRIBUTION_ANCHOR_MAX}
                  value={value.perCycleContributionCapAnchor}
                  onChange={(e) =>
                    onChange({
                      ...value,
                      perCycleContributionCapAnchor:
                        Number(e.target.value) || value.maxContributionAnchor,
                    })
                  }
                  className="mt-1 w-full rounded-lg border border-card-border bg-card px-2.5 py-1.5 font-mono text-body-sm text-foreground"
                />
              </label>
            )}
          </div>

          <div className="flex flex-wrap gap-4 text-body-sm text-muted">
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={value.allowCampaignFundPacContributions}
                onChange={(e) =>
                  onChange({ ...value, allowCampaignFundPacContributions: e.target.checked })
                }
                className="rounded"
              />
              Allow campaign funds
            </label>
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={value.allowPersonalPacContributions}
                onChange={(e) =>
                  onChange({ ...value, allowPersonalPacContributions: e.target.checked })
                }
                className="rounded"
              />
              Allow personal wealth
            </label>
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={value.allowCorporatePacContributions}
                onChange={(e) =>
                  onChange({ ...value, allowCorporatePacContributions: e.target.checked })
                }
                className="rounded"
              />
              Allow corporate giving
            </label>
          </div>
        </div>
      )}
    </div>
  );
}
