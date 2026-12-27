"use client";

import { BadgeCount } from "@/components/ui/Badge";
import { AutopilotCard } from "../AutopilotCard";
import IndustrialRelationsSection from "../IndustrialRelationsSection";
import InternalSupplyPanel from "../InternalSupplyPanel";
import type { CorpTabId, CorporationDetail, SectorDetail } from "../CorporationPageTypes";
import { DenseSection, useCorpMoney } from "../dense/DenseKit";
import { GroupSupplyOffice } from "../groups/GroupSupplyOffice";
import CeoSupplyContractsPanel from "./CeoSupplyContractsPanel";
import { OperatingReservePanel } from "./OperatingReservePanel";
import { PolicyRow } from "./PolicyRow";
import { ShareBuybackEscrowPanel } from "./ShareBuybackEscrowPanel";

interface CeoPoliciesViewProps {
  corporation: CorporationDetail;
  sectors: SectorDetail[];
  corpId: string;
  currentTurn: number;
  onRefresh: () => void;
  onTabChange?: (tab: CorpTabId) => void;
  editShareBuybackMode: "instant" | "escrow";
  setEditShareBuybackMode: (val: "instant" | "escrow") => void;
  editEscrowFundingPerTurn: string;
  setEditEscrowFundingPerTurn: (val: string) => void;
  buybackSaving: boolean;
  buybackError: string;
  buybackSuccess: string;
  onSaveBuyback: () => void;
}

/**
 * Tier 2 of the CEO Office: every set-and-forget policy rendered as one
 * scannable ledger row. Expanding a row reveals its full controls in place.
 */
export function CeoPoliciesView({
  corporation,
  sectors,
  corpId,
  currentTurn,
  onRefresh,
  onTabChange,
  editShareBuybackMode,
  setEditShareBuybackMode,
  editEscrowFundingPerTurn,
  setEditEscrowFundingPerTurn,
  buybackSaving,
  buybackError,
  buybackSuccess,
  onSaveBuyback,
}: CeoPoliciesViewProps) {
  const money = useCorpMoney(corporation.liquidCurrencyCode, corporation.countryId);

  const autopilot = corporation.autopilot ?? null;
  const canShowAutopilot =
    !corporation.ceoVacant &&
    !!corporation.ceoCharacterId &&
    !corporation.countryOwnerId &&
    !corporation.isNationalized;
  const autopilotProposalCount = autopilot
    ? Object.values(autopilot.proposals ?? {}).filter(Boolean).length
    : 0;
  const autopilotAdvisoryCount = autopilot?.advisories?.length ?? 0;
  const autopilotAttentionCount = autopilotProposalCount + autopilotAdvisoryCount;
  const autopilotSummary = autopilot
    ? autopilotAttentionCount > 0
      ? `On · ${autopilot.assistant?.name ?? "Active"} · ${autopilotAttentionCount} pending`
      : `On · ${autopilot.assistant?.name ?? "Active"}`
    : "Off";

  const isInGroup =
    !!corporation.isFormalizedSubsidiary ||
    !!corporation.parentCorporation ||
    (corporation.subsidiaries?.length ?? 0) > 0;

  const hasSupplyContracts =
    Boolean(corporation.supplyAgreementsEnabled) || Boolean(corporation.retailV2Enabled);

  const hasReserve = corporation.operatingReserveBalance !== undefined;
  const reserveBalance = corporation.operatingReserveBalance ?? 0;
  const reservePerTurn = corporation.operatingReserveFundingPerTurn ?? 0;

  const isPublic = !corporation.isPrivate && !corporation.countryOwnerId;
  const escrowBalance = corporation.shareEscrowBalance ?? 0;
  const hasBuybackEscrow =
    isPublic && !(corporation.equityMarketPoolActive === true && escrowBalance === 0);
  const buybackSummary = `${
    (corporation.shareBuybackMode ?? "instant") === "escrow" ? "Escrow" : "Instant buyback"
  } · ${money.fmt(escrowBalance)} balance`;

  return (
    <DenseSection
      id="ceo-policies"
      title="Policies"
      meta="Set-and-forget rules · click any row to adjust"
    >
      {canShowAutopilot && (
        <PolicyRow
          id="autopilot"
          label="Autopilot"
          summary={autopilotSummary}
          badge={
            autopilotAttentionCount > 0 ? (
              <BadgeCount count={autopilotAttentionCount} color="warning" />
            ) : undefined
          }
          defaultOpen={autopilotAttentionCount > 0}
        >
          <AutopilotCard
            corporation={corporation}
            corpId={corpId}
            onTabChange={onTabChange ?? (() => undefined)}
            onRefresh={onRefresh}
          />
        </PolicyRow>
      )}

      <PolicyRow
        id="ceo-internal-supply"
        label="Internal supply"
        summary="Transfer priority & internal pricing"
      >
        <InternalSupplyPanel
          key={corpId}
          corpId={corpId}
          section="policy"
          onOpenFlows={onTabChange ? () => onTabChange("commodities") : undefined}
        />
      </PolicyRow>

      {isInGroup && (
        <PolicyRow
          id="ceo-group-supply"
          label="Group supply"
          summary="Parent & subsidiary supply participation"
        >
          <GroupSupplyOffice corpId={corpId} />
        </PolicyRow>
      )}

      {hasSupplyContracts && (
        <PolicyRow
          id="ceo-supply-contracts"
          label="Direct supply contracts"
          summary={
            corporation.retailV2Enabled
              ? "Retail wholesale pool & direct contracts"
              : "Bilateral CEO-to-CEO supply contracts"
          }
          actionLabel="Manage"
        >
          <CeoSupplyContractsPanel
            corpId={corpId}
            sectors={sectors}
            supplyAgreementsEnabled={Boolean(corporation.supplyAgreementsEnabled)}
            retailV2Enabled={Boolean(corporation.retailV2Enabled)}
            onRefresh={onRefresh}
          />
        </PolicyRow>
      )}

      {hasReserve && (
        <PolicyRow
          id="ceo-operating-reserve"
          label="Operating reserve"
          summary={`${money.fmt(reserveBalance)} balance · ${money.fmt(reservePerTurn)}/turn`}
        >
          <OperatingReservePanel
            key={corpId}
            corpId={corpId}
            corporation={corporation}
            onRefresh={onRefresh}
          />
        </PolicyRow>
      )}

      {hasBuybackEscrow && (
        <PolicyRow id="ceo-buyback-escrow" label="Buyback escrow" summary={buybackSummary}>
          <ShareBuybackEscrowPanel
            corpId={corpId}
            corporation={corporation}
            currentTurn={currentTurn}
            editShareBuybackMode={editShareBuybackMode}
            setEditShareBuybackMode={setEditShareBuybackMode}
            editEscrowFundingPerTurn={editEscrowFundingPerTurn}
            setEditEscrowFundingPerTurn={setEditEscrowFundingPerTurn}
            saving={buybackSaving}
            saveError={buybackError}
            saveSuccess={buybackSuccess}
            onSaveSettings={onSaveBuyback}
            onRefresh={onRefresh}
          />
        </PolicyRow>
      )}

      <PolicyRow
        id="ceo-industrial-relations"
        label="Industrial relations"
        summary="Union bargaining campaigns & active agreements"
        actionLabel="Manage"
      >
        <IndustrialRelationsSection corpId={corpId} />
      </PolicyRow>
    </DenseSection>
  );
}
