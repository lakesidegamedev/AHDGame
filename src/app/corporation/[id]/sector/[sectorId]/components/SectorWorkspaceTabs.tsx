"use client";

import { BarChart3, BriefcaseBusiness, Factory, Settings2, UsersRound } from "lucide-react";
import { pillClass } from "@/components/ui/selectedState";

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
    <div className="flex gap-1 overflow-x-auto" role="tablist" aria-label="Sector workspace">
      {(
        [
          ["overview", "Overview", BarChart3],
          ["operations", "Operations", Factory],
          ["market", "Market & supply", BriefcaseBusiness],
          ...(labourEnabled ? [["people", "People", UsersRound]] : []),
          ...(isCeo ? [["management", "Manage", Settings2]] : []),
        ] as [WorkspaceTab, string, typeof BarChart3][]
      ).map(([id, label, Icon]) => (
        <button
          key={id}
          type="button"
          role="tab"
          aria-selected={activeTab === id}
          onClick={() => onChange(id)}
          className={`inline-flex h-8 shrink-0 items-center gap-1.5 px-3 text-body-sm font-medium ${pillClass(activeTab === id)}`}
        >
          <Icon className="h-4 w-4" />
          {label}
        </button>
      ))}
    </div>
  );
}
