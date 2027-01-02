"use client";

import { useCallback, type ReactNode } from "react";
import { isSprawlExemptSectorType } from "@/lib/constants/corporations";
import type { CompanyControlsView } from "@/lib/corporations/queries/corporationDetail/companyControls";
import type {
  CeoSubTabId,
  CorpTabId,
  CorporationDetail,
  Financials,
  SectorDetail,
} from "./CorporationPageTypes";
import CeoBudgetPanel from "./ceo/CeoBudgetPanel";
import CeoCapitalPanel from "./ceo/CeoCapitalPanel";
import { CeoCorporateActionsView } from "./ceo/CeoCorporateActionsView";
import CeoOperationsTable, {
  type SiteCapacityResult,
  type SectorLeverResult,
} from "./ceo/CeoOperationsTable";
import { CeoControls } from "./ceo/controls/CeoControls";
import { CeoPoliciesView } from "./ceo/CeoPoliciesView";
import { useCeoOfficeState } from "./ceo/useCeoOfficeState";
import { SmallButton } from "./dense/DenseKit";
import { apiErrorText } from "@/lib/errors/catalog";

interface CeoOfficeTabProps {
  activeSection?: CeoSubTabId;
  treasuryExtras?: ReactNode;
  privateShareholderActions?: ReactNode;
  corporation: CorporationDetail;
  financials: Financials;
  sectors: SectorDetail[];
  /** The settings the sites run on. Absent in a world without plants. */
  controls?: CompanyControlsView;
  corpId: string;
  currentTurn: number;
  onRefresh: () => void | Promise<void>;
  /** CEO's personal liquid wealth in ₳ (Fund company modal on public corps). */
  myCashOnHand: number;
  /** CEO's per-currency personal liquid balances (Fund company modal). */
  myCurrencyBalances?: Partial<Record<string, number>>;
  /** Switches to the tab named by an autopilot advisory or section link. */
  onTabChange?: (tab: CorpTabId) => void;
  /** Viewer's character id, matched against board seats in the CEO pay hint. */
  myCharacterId?: string | null;
  /** Opens the Board tab at the seats or Director desk sub-tab. */
  onOpenBoard?: (sub: "seats" | "director") => void;
}

async function postJson(
  url: string,
  body: Record<string, unknown>
): Promise<{ ok: boolean; data: Record<string, unknown> }> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: res.ok, data };
}

/**
 * The CEO's console organized into three gravity tiers:
 * Desk (company controls, income, funding, sector operations),
 * Policies (compact set-and-forget rules expanding in place), and
 * Corporate Actions (rare structural events, splits, M&A, charter, exit).
 */
export default function CeoOfficeTab({
  activeSection = "ceo",
  treasuryExtras,
  privateShareholderActions,
  corporation,
  financials,
  sectors,
  controls,
  corpId,
  currentTurn,
  onRefresh,
  myCashOnHand,
  myCurrencyBalances,
  onTabChange,
  myCharacterId,
  onOpenBoard,
}: CeoOfficeTabProps) {
  const [s, set] = useCeoOfficeState(corporation);

  async function handleSaveBuyback() {
    set({ buybackSaving: true, buybackError: "", buybackSuccess: "" });
    try {
      const { ok, data } = await postJson(`/api/corporations/${corpId}/settings`, {
        shareBuybackMode: s.editShareBuybackMode,
        escrowFundingPerTurn: Math.max(0, Number(s.editEscrowFundingPerTurn) || 0),
      });
      if (ok) {
        set({ buybackSuccess: "Buyback settings saved." });
        onRefresh();
      } else {
        set({ buybackError: apiErrorText(data, "Failed to save buyback settings") });
      }
    } catch {
      set({ buybackError: "Network error" });
    } finally {
      set({ buybackSaving: false });
    }
  }

  const sectorLever = useCallback(
    async (
      sectorId: string,
      path: string,
      body: Record<string, unknown>
    ): Promise<SectorLeverResult> => {
      try {
        const { ok, data } = await postJson(
          `/api/corporations/${corpId}/sectors/${sectorId}/${path}`,
          body
        );
        if (!ok) return { ok: false, error: apiErrorText(data, "Failed to save") };
        onRefresh();
        return { ok: true };
      } catch {
        return { ok: false, error: "Network error" };
      }
    },
    [corpId, onRefresh]
  );

  async function handleSectorGrowth(
    sectorId: string,
    targetGrowthRate: number,
    body?: { preview?: boolean }
  ) {
    try {
      const { ok, data } = await postJson(
        `/api/corporations/${corpId}/sectors/${sectorId}/growth`,
        {
          targetGrowthRate,
          ...(body?.preview ? { preview: true } : {}),
        }
      );
      if (!ok) return { ok: false, error: apiErrorText(data, "Failed to apply") };
      if (!body?.preview) onRefresh();
      return {
        ok: true,
        projectedCostPerTurn: data.projectedCostPerTurn as number | undefined,
        currentCostPerTurn: data.currentCostPerTurn as number | undefined,
        costDeltaPerTurn: data.costDeltaPerTurn as number | undefined,
      };
    } catch {
      return { ok: false, error: "Network error" };
    }
  }

  /** Pauses or restarts the checked sites together. */
  async function handleCapacity(
    sectorIds: string[],
    capacity: "mothball" | "reactivate",
    preview: boolean
  ): Promise<SiteCapacityResult> {
    try {
      const { ok, data } = await postJson(`/api/corporations/${corpId}/sectors/bulk`, {
        sectorIds,
        capacity,
        preview,
      });
      if (!ok) return { ok: false, error: apiErrorText(data, "Failed to apply") };
      if (!preview) onRefresh();
      return { ok: true, capacity: data.capacity as SiteCapacityResult["capacity"] };
    } catch {
      return { ok: false, error: "Network error" };
    }
  }

  const autopilot = corporation.autopilot ?? null;
  const autopilotProposalCount = autopilot
    ? Object.values(autopilot.proposals ?? {}).filter(Boolean).length
    : 0;
  const autopilotAdvisoryCount = autopilot?.advisories?.length ?? 0;
  const autopilotAttentionCount = autopilotProposalCount + autopilotAdvisoryCount;

  if (activeSection === "ceo-policies") {
    return (
      <CeoPoliciesView
        corporation={corporation}
        sectors={sectors}
        corpId={corpId}
        currentTurn={currentTurn}
        onRefresh={onRefresh}
        onTabChange={onTabChange}
        editShareBuybackMode={s.editShareBuybackMode}
        setEditShareBuybackMode={(val) => set({ editShareBuybackMode: val })}
        editEscrowFundingPerTurn={s.editEscrowFundingPerTurn}
        setEditEscrowFundingPerTurn={(val) => set({ editEscrowFundingPerTurn: val })}
        buybackSaving={s.buybackSaving}
        buybackError={s.buybackError}
        buybackSuccess={s.buybackSuccess}
        onSaveBuyback={handleSaveBuyback}
      />
    );
  }

  if (activeSection === "ceo-actions") {
    return (
      <CeoCorporateActionsView
        corporation={corporation}
        corpId={corpId}
        myCharacterId={myCharacterId}
        myCashOnHand={myCashOnHand}
        myCurrencyBalances={myCurrencyBalances}
        onRefresh={onRefresh}
        onTabChange={onTabChange}
        treasuryExtras={treasuryExtras}
        privateShareholderActions={privateShareholderActions}
      />
    );
  }

  return (
    <div className="space-y-8">
      {autopilot != null && (
        <div
          className={`flex flex-wrap items-center justify-between gap-3 rounded-[var(--corp-rad,6px)] border px-3 py-2 text-body-sm ${
            autopilotAttentionCount > 0
              ? "border-warning/40 bg-warning/10 text-foreground"
              : "border-card-border bg-card-elevated/40 text-muted"
          }`}
          data-testid="ceo-desk-autopilot-strip"
        >
          <span>
            <strong className="text-foreground">Autopilot is on.</strong>{" "}
            {autopilotAttentionCount > 0
              ? `${autopilotAttentionCount} ${autopilotAttentionCount === 1 ? "item needs" : "items need"} your review.`
              : "Budgets reset each turn while autopilot runs."}
          </span>
          {onTabChange && (
            <SmallButton onClick={() => onTabChange("ceo-policies")}>Open policies</SmallButton>
          )}
        </div>
      )}

      <CeoControls
        corporation={corporation}
        financials={financials}
        sectors={sectors}
        controls={controls}
        corpId={corpId}
        onRefresh={onRefresh}
      />

      <div className="grid gap-x-8 gap-y-6 xl:grid-cols-[minmax(0,1fr)_320px]">
        <CeoBudgetPanel
          corporation={corporation}
          financials={financials}
          sectorCount={sectors.length}
          allSectorsSprawlExempt={
            sectors.length > 0 &&
            sectors.every((sector) => isSprawlExemptSectorType(sector.sectorType))
          }
          corpId={corpId}
          myCharacterId={myCharacterId}
          onOpenBoard={onOpenBoard}
          onRefresh={onRefresh}
        />
        <CeoCapitalPanel
          mode="desk"
          corpId={corpId}
          corporation={corporation}
          currentTurn={currentTurn}
          myCashOnHand={myCashOnHand}
          myCurrencyBalances={myCurrencyBalances}
          onRefresh={onRefresh}
          editShareBuybackMode={s.editShareBuybackMode}
          setEditShareBuybackMode={(val) => set({ editShareBuybackMode: val })}
          editEscrowFundingPerTurn={s.editEscrowFundingPerTurn}
          setEditEscrowFundingPerTurn={(val) => set({ editEscrowFundingPerTurn: val })}
          saving={s.buybackSaving}
          buybackError={s.buybackError}
          buybackSuccess={s.buybackSuccess}
          onSaveSettings={handleSaveBuyback}
          onOpenTreasury={onTabChange ? () => onTabChange("ceo-policies") : undefined}
        />
      </div>

      <CeoOperationsTable
        corporation={corporation}
        sectors={sectors}
        corpId={corpId}
        onSavePolicy={(sectorId, productionPolicy) =>
          sectorLever(sectorId, "policy", { productionPolicy })
        }
        onSetPricing={(sectorId, target) => sectorLever(sectorId, "pricing", { target })}
        onSetWage={(sectorId, wageLevel) => sectorLever(sectorId, "wage", { wageLevel })}
        onCapacity={handleCapacity}
        onSectorGrowth={handleSectorGrowth}
        onCapacityBuilt={onRefresh}
      />
    </div>
  );
}
