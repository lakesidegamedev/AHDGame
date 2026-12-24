"use client";

import { useState, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { Badge } from "@/components/ui/Badge";
import { OPERATING_SECTOR_TYPE_LABELS } from "@/lib/constants/corporationsClient";
import { formatShares } from "@/lib/ui/numbers";
import type { CorpTabId, CorporationDetail } from "../CorporationPageTypes";
import { DenseSection } from "../dense/DenseKit";
import ShareIssuanceModal from "../shares/ShareIssuanceModal";
import { CeoStockSplitModal } from "../shares/StockSplitModal";
import CeoGovernancePanel from "./CeoGovernancePanel";
import { GovernanceRow } from "./GovernanceRow";

const CeoCorporationSettingsModal = dynamic(
  () => import("./CeoCorporationSettingsModal").then((m) => m.CeoCorporationSettingsModal),
  { ssr: false }
);

const ISSUANCE_COOLDOWN_MS = 24 * 60 * 60 * 1000;

interface CeoCorporateActionsViewProps {
  corporation: CorporationDetail;
  corpId: string;
  myCharacterId?: string | null;
  myCashOnHand: number;
  myCurrencyBalances?: Partial<Record<string, number>>;
  onRefresh: () => void;
  onTabChange?: (tab: CorpTabId) => void;
  treasuryExtras?: ReactNode;
  privateShareholderActions?: ReactNode;
}

function GravityTag({
  label,
  color = "default",
}: {
  label: string;
  color?: "default" | "warning" | "error";
}) {
  return (
    <Badge color={color} variant="subtle" className="text-body-xs">
      {label}
    </Badge>
  );
}

/**
 * Tier 3 of the CEO Office: rare, structural, vote-gated, or irreversible
 * corporate actions grouped by gravity. Each action opens a focused modal or
 * inline confirmation instead of cluttering the daily Desk.
 */
export function CeoCorporateActionsView({
  corporation,
  corpId,
  myCharacterId,
  myCashOnHand,
  myCurrencyBalances,
  onRefresh,
  onTabChange,
  treasuryExtras,
  privateShareholderActions,
}: CeoCorporateActionsViewProps) {
  const [fundModal, setFundModal] = useState<{ cooldownRemaining: number } | null>(null);
  const [splitModalOpen, setSplitModalOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const isPublic = !corporation.isPrivate && !corporation.countryOwnerId;
  const isStateOwned = !!corporation.countryOwnerId || corporation.isNationalized === true;
  const hasStructure =
    !!corporation.isFormalizedSubsidiary ||
    !!corporation.canFormalizeAsSubsidiary ||
    !!corporation.canManageAsParent ||
    !!corporation.canSpinOff ||
    !!corporation.parentCorporation ||
    (corporation.subsidiaries?.length ?? 0) > 0;
  const showMaSection = Boolean(corporation.canManageAcquisitions) || hasStructure;

  const primaryLabel =
    OPERATING_SECTOR_TYPE_LABELS[corporation.type as keyof typeof OPERATING_SECTOR_TYPE_LABELS] ??
    corporation.type;
  const secondaryLabel = corporation.secondaryType
    ? (OPERATING_SECTOR_TYPE_LABELS[
        corporation.secondaryType as keyof typeof OPERATING_SECTOR_TYPE_LABELS
      ] ?? corporation.secondaryType)
    : null;

  function openFundCompany() {
    const remaining = corporation.lastShareIssuance
      ? Math.max(
          0,
          ISSUANCE_COOLDOWN_MS - (Date.now() - new Date(corporation.lastShareIssuance).getTime())
        )
      : 0;
    setFundModal({ cooldownRemaining: remaining });
  }

  return (
    <div className="space-y-8">
      <DenseSection title="Equity & capital" meta="Major capital changes">
        {isPublic && (
          <GovernanceRow
            label="Issue shares / Fund company"
            summary={
              <span className="inline-flex flex-wrap items-center gap-2">
                <span>
                  Issue new equity to the public or inject personal cash with a 15% premium.
                </span>
                <GravityTag label="Cooldown" />
              </span>
            }
            actionLabel="Issue shares"
            onAction={openFundCompany}
          />
        )}
        {!isStateOwned && (
          <GovernanceRow
            label="Stock split / Reverse split"
            summary={
              <span className="inline-flex flex-wrap items-center gap-2">
                <span>
                  {formatShares(corporation.totalShares)} shares outstanding. Rescales share count
                  without changing market cap.
                </span>
                <GravityTag label="Cooldown" color="warning" />
              </span>
            }
            actionLabel="Stock split"
            onAction={() => setSplitModalOpen(true)}
          />
        )}
        {privateShareholderActions && (
          <GovernanceRow
            label="Private shareholders"
            summary={
              <span className="inline-flex flex-wrap items-center gap-2">
                <span>Invite or manage direct owners for this private company.</span>
                <GravityTag label="Major" />
              </span>
            }
            actionLabel="Manage"
          >
            {privateShareholderActions}
          </GovernanceRow>
        )}
      </DenseSection>

      {showMaSection && (
        <DenseSection title="M&A & structure" meta="Group and ownership changes">
          {corporation.canManageAcquisitions && (
            <GovernanceRow
              label="Mergers & acquisitions"
              summary={
                <span className="inline-flex flex-wrap items-center gap-2">
                  <span>Acquire rivals, merge companies, or respond to buyout offers.</span>
                  <GravityTag label="Major" color="warning" />
                </span>
              }
              actionLabel="Open M&A desk"
              onAction={onTabChange ? () => onTabChange("deals") : undefined}
            />
          )}
          {hasStructure && (
            <GovernanceRow
              label="Corporate structure & spin-offs"
              summary={
                <span className="inline-flex flex-wrap items-center gap-2">
                  <span>
                    Formalize or spin off subsidiaries and manage parent/child relationships.
                  </span>
                  <GravityTag label="Major" color="warning" />
                </span>
              }
              actionLabel="Manage structure"
              onAction={onTabChange ? () => onTabChange("structure") : undefined}
            />
          )}
        </DenseSection>
      )}

      <DenseSection title="Charter & identity" meta="Branding, listing, and special charters">
        <GovernanceRow
          label="Name, logo, banner & industry focus"
          summary={
            <span className="inline-flex flex-wrap items-center gap-2">
              <span>{secondaryLabel ? `${primaryLabel} / ${secondaryLabel}` : primaryLabel}</span>
              <GravityTag label="Identity" />
            </span>
          }
          actionLabel="Edit identity"
          onAction={() => setSettingsOpen(true)}
        />
      </DenseSection>

      {treasuryExtras}

      <CeoGovernancePanel corporation={corporation} corpId={corpId} onRefresh={onRefresh} />

      {fundModal && (
        <ShareIssuanceModal
          corporation={corporation}
          corpId={corpId}
          myCashOnHand={myCashOnHand}
          myCurrencyBalances={myCurrencyBalances}
          issuanceOnCooldown={fundModal.cooldownRemaining > 0}
          issuanceCooldownRemaining={fundModal.cooldownRemaining}
          initialMode="ceo"
          onClose={() => setFundModal(null)}
          onSuccess={onRefresh}
        />
      )}

      {splitModalOpen && (
        <CeoStockSplitModal
          open={splitModalOpen}
          onClose={() => setSplitModalOpen(false)}
          corporation={corporation}
          corpId={corpId}
          myCharacterId={myCharacterId}
          myCashOnHand={myCashOnHand}
          onRefresh={onRefresh}
        />
      )}

      {settingsOpen && (
        <CeoCorporationSettingsModal
          open={settingsOpen}
          onClose={() => setSettingsOpen(false)}
          corporation={corporation}
          corpId={corpId}
          onRefresh={onRefresh}
        />
      )}
    </div>
  );
}
