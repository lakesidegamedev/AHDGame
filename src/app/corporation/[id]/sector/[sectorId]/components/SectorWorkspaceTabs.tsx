"use client";

import { BarChart3, BriefcaseBusiness, Factory, Settings2, UsersRound } from "lucide-react";

export type WorkspaceTab = "overview" | "operations" | "market" | "people" | "management";

export default function SectorWorkspaceTabs({
  activeTab,
  onChange,
  isCeo,
  labourEnabled,
}: {
  activeTab: WorkspaceTab;
  onChange: (tab: WorkspaceTab) => void;
  isCeo: boolean;
  labourEnabled: boolean;
}) {
  return (
    <div
      className="flex gap-1 overflow-x-auto border-b border-card-border"
      role="tablist"
      aria-label="Sector workspace"
    >
      {(
        [
          ["overview", "Overview", BarChart3],
          ["operations", "Operations", Factory],
          ["market", "Market & supply", BriefcaseBusiness],
          ...(labourEnabled ? [["people", "People", UsersRound]] : []),
          ...(isCeo ? [["management", "Manage", Settings2]] : []),
        ] as [WorkspaceTab, string, typeof BarChart3][]
      ).map(([id, label, Icon]) => {
        const active = activeTab === id;
        return (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(id)}
            className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-3.5 py-2.5 text-body-sm font-medium transition-colors ${
              active
                ? "border-primary text-foreground"
                : "border-transparent text-muted hover:border-card-border hover:text-foreground"
            }`}
          >
            <Icon className="h-4 w-4" aria-hidden />
            <span>{label}</span>
          </button>
        );
      })}
    </div>
  );
}
