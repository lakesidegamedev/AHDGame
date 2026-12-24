"use client";

import { GroupSupplyOffice } from "./groups/GroupSupplyOffice";
import InternalSupplyPanel from "./InternalSupplyPanel";
import { useCallback, type ReactNode } from "react";
import {
  CORP_OVERHEAD_MAX_REVENUE_MULTIPLE,
  isSprawlExemptSectorType,
  type OperatingSectorType,
} from "@/lib/constants/corporations";
import type {
  CeoSubTabId,
  CorpTabId,
  CorporationDetail,
  Financials,
  SectorDetail,
} from "./CorporationPageTypes";
import { AutopilotCard } from "./AutopilotCard";
import CeoBudgetPanel from "./ceo/CeoBudgetPanel";
import CeoCapitalPanel from "./ceo/CeoCapitalPanel";
import CeoGovernancePanel from "./ceo/CeoGovernancePanel";
import CeoSupplyContractsPanel from "./ceo/CeoSupplyContractsPanel";
import CeoOperationsTable, {
  type BulkOperationsResult,
  type SectorLeverResult,
} from "./ceo/CeoOperationsTable";
import IndustrialRelationsSection from "./IndustrialRelationsSection";
import { useCeoOfficeState } from "./ceo/useCeoOfficeState";
import { SmallButton } from "./dense/DenseKit";
import { apiErrorText } from "@/lib/errors/catalog";

interface CeoOfficeTabProps {
  activeSection?: CeoSubTabId;
  treasuryExtras?: ReactNode;
  corporation: CorporationDetail;
  financials: Financials;
  sectors: SectorDetail[];
  corpId: string;
  currentTurn: number;
  onRefresh: () => void;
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
 * The CEO's console split into four cadence-based sub-tabs:
 * Desk (daily budgets, dividend, funding, sector operations),
 * Capital & Treasury, Supply & Contracts, and Autonomy & Governance.
 */
export default function CeoOfficeTab({
  activeSection = "ceo",
  treasuryExtras,
  corporation,
  financials,
  sectors,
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

  async function handleSaveBudgets() {
    const marketing = Math.max(0, Number(s.editMarketingBudget) || 0);
    const logistics = Math.max(0, Number(s.editLogisticsBudget) || 0);
    const rd = Math.max(0, Number(s.editRdBudget) || 0);
    // Mirror the server's caps so the CEO gets a clear message before a 400.
    if (financials.totalRevenue > 0) {
      const combined = marketing + logistics + rd + (corporation.ceoSalary ?? 0);
      if (combined > financials.totalRevenue * CORP_OVERHEAD_MAX_REVENUE_MULTIPLE) {
        set({
          budgetError:
            "Combined budgets pass 150% of revenue. Lower marketing, logistics or R&D before saving.",
          budgetSuccess: "",
        });
        return;
      }
    }

    set({ budgetSaving: true, budgetError: "", budgetSuccess: "" });
    try {
      const { ok, data } = await postJson(`/api/corporations/${corpId}/settings`, {
        marketingBudget: marketing,
        logisticsBudget: logistics,
        rdBudget: rd,
      });
      if (ok) {
        set({ budgetSuccess: "Budgets saved." });
        onRefresh();
      } else {
        set({ budgetError: apiErrorText(data, "Failed to save budgets") });
      }
    } catch {
      set({ budgetError: "Network error" });
    } finally {
      set({ budgetSaving: false });
    }
  }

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

  async function handleSaveDividend() {
    set({ dividendSaving: true, dividendError: "", dividendSuccess: "" });
    try {
      const { ok, data } = await postJson(`/api/corporations/${corpId}/dividends`, {
        dividendRate: s.editDividendRate,
      });
      if (ok) {
        set({ dividendSuccess: "Dividend updated." });
        onRefresh();
      } else {
        set({ dividendError: apiErrorText(data, "Failed to update the dividend") });
      }
    } catch {
      set({ dividendError: "Network error" });
    } finally {
      set({ dividendSaving: false });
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

  /** Atomic bulk set for one scope or an explicit list of selected sectors. */
  async function handleBulkOperations(
    countryId: string | null,
    sectorType: OperatingSectorType | null,
    body: {
      sectorIds?: string[];
      targetGrowthRate?: number;
      productionPolicy?: number; // pragma: allowlist secret
      pricingPosture?: number | null;
      wageLevel?: number;
      capacity?: "mothball" | "reactivate";
      preview?: boolean;
    }
  ): Promise<BulkOperationsResult> {
    try {
      const { ok, data } = await postJson(`/api/corporations/${corpId}/sectors/bulk`, {
        ...(countryId ? { countryId } : {}),
        ...(sectorType ? { sectorType } : {}),
        ...body,
      });
      if (!ok) return { ok: false, error: apiErrorText(data, "Failed to apply") };
      if (!body.preview) onRefresh();
      return {
        ok: true,
        matchedCount: data.matchedCount as number | undefined,
        growth: data.growth as BulkOperationsResult["growth"],
        wages: data.wages as BulkOperationsResult["wages"],
        capacity: data.capacity as BulkOperationsResult["capacity"],
      };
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

  if (activeSection === "ceo-capital") {
    return (
      <div className="space-y-8">
        <CeoCapitalPanel
          mode="treasury"
          corpId={corpId}
          corporation={corporation}
          financials={financials}
          currentTurn={currentTurn}
          myCashOnHand={myCashOnHand}
          myCurrencyBalances={myCurrencyBalances}
          onRefresh={onRefresh}
          editDividendRate={s.editDividendRate}
          setEditDividendRate={(val) => set({ editDividendRate: val })}
          dividendSaving={s.dividendSaving}
          dividendError={s.dividendError}
          dividendSuccess={s.dividendSuccess}
          onSaveDividend={handleSaveDividend}
          editShareBuybackMode={s.editShareBuybackMode}
          setEditShareBuybackMode={(val) => set({ editShareBuybackMode: val })}
          editEscrowFundingPerTurn={s.editEscrowFundingPerTurn}
          setEditEscrowFundingPerTurn={(val) => set({ editEscrowFundingPerTurn: val })}
          saving={s.buybackSaving}
          buybackError={s.buybackError}
          buybackSuccess={s.buybackSuccess}
          onSaveSettings={handleSaveBuyback}
        />
        {treasuryExtras}
      </div>
    );
  }

  if (activeSection === "ceo-supply") {
    return (
      <div className="space-y-8">
        <GroupSupplyOffice corpId={corpId} />
        <InternalSupplyPanel
          key={corpId}
          corpId={corpId}
          section="policy"
          onOpenFlows={onTabChange ? () => onTabChange("commodities") : undefined}
        />
        <CeoSupplyContractsPanel
          corpId={corpId}
          sectors={sectors}
          supplyAgreementsEnabled={Boolean(corporation.supplyAgreementsEnabled)}
          retailV2Enabled={Boolean(corporation.retailV2Enabled)}
          onRefresh={onRefresh}
        />
      </div>
    );
  }

  if (activeSection === "ceo-governance") {
    return (
      <div className="space-y-8">
        <AutopilotCard
          corporation={corporation}
          corpId={corpId}
          onTabChange={onTabChange ?? (() => undefined)}
          onRefresh={onRefresh}
        />
        <IndustrialRelationsSection corpId={corpId} />
        <CeoGovernancePanel corporation={corporation} corpId={corpId} onRefresh={onRefresh} />
      </div>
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
            <SmallButton onClick={() => onTabChange("ceo-governance")}>Manage autonomy</SmallButton>
          )}
        </div>
      )}

      <div className="grid gap-x-8 gap-y-6 xl:grid-cols-[minmax(0,1fr)_320px]">
        <CeoBudgetPanel
          corporation={corporation}
          financials={financials}
          sectorCount={sectors.length}
          allSectorsSprawlExempt={
            sectors.length > 0 &&
            sectors.every((sector) => isSprawlExemptSectorType(sector.sectorType))
          }
          editMarketingBudget={s.editMarketingBudget}
          setEditMarketingBudget={(val) => set({ editMarketingBudget: val })}
          editLogisticsBudget={s.editLogisticsBudget}
          setEditLogisticsBudget={(val) => set({ editLogisticsBudget: val })}
          editRdBudget={s.editRdBudget}
          setEditRdBudget={(val) => set({ editRdBudget: val })}
          saving={s.budgetSaving}
          budgetError={s.budgetError}
          budgetSuccess={s.budgetSuccess}
          onSaveSettings={handleSaveBudgets}
          corpId={corpId}
          myCharacterId={myCharacterId}
          onOpenBoard={onOpenBoard}
        />
        <CeoCapitalPanel
          mode="desk"
          corpId={corpId}
          corporation={corporation}
          financials={financials}
          currentTurn={currentTurn}
          myCashOnHand={myCashOnHand}
          myCurrencyBalances={myCurrencyBalances}
          onRefresh={onRefresh}
          editDividendRate={s.editDividendRate}
          setEditDividendRate={(val) => set({ editDividendRate: val })}
          dividendSaving={s.dividendSaving}
          dividendError={s.dividendError}
          dividendSuccess={s.dividendSuccess}
          onSaveDividend={handleSaveDividend}
          editShareBuybackMode={s.editShareBuybackMode}
          setEditShareBuybackMode={(val) => set({ editShareBuybackMode: val })}
          editEscrowFundingPerTurn={s.editEscrowFundingPerTurn}
          setEditEscrowFundingPerTurn={(val) => set({ editEscrowFundingPerTurn: val })}
          saving={s.buybackSaving}
          buybackError={s.buybackError}
          buybackSuccess={s.buybackSuccess}
          onSaveSettings={handleSaveBuyback}
          onOpenTreasury={onTabChange ? () => onTabChange("ceo-capital") : undefined}
        />
      </div>

      <CeoOperationsTable
        corporation={corporation}
        sectors={sectors}
        corpId={corpId}
        onSavePolicy={(sectorId, productionPolicy) =>
          sectorLever(sectorId, "policy", { productionPolicy })
        }
        onSetPricing={(sectorId, pricingPosture) =>
          sectorLever(sectorId, "pricing", { pricingPosture, pricingMode: "market" })
        }
        onSetWage={(sectorId, wageLevel) => sectorLever(sectorId, "wage", { wageLevel })}
        onBulkOperations={handleBulkOperations}
        onSectorGrowth={handleSectorGrowth}
        onCapacityBuilt={onRefresh}
      />
    </div>
  );
}
