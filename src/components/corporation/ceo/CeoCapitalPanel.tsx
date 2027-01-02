"use client";

import { useState } from "react";
import Link from "next/link";
import type { CorporationDetail } from "../CorporationPageTypes";
import ShareIssuanceModal from "../shares/ShareIssuanceModal";
import { DenseSection, KVList, KVRow, SmallButton, useCorpMoney } from "../dense/DenseKit";
import { CapitalInjectionPanel } from "./CapitalInjectionPanel";
import { ShareBuybackEscrowPanel } from "./ShareBuybackEscrowPanel";
import { OperatingReservePanel } from "./OperatingReservePanel";

const ISSUANCE_COOLDOWN_MS = 24 * 60 * 60 * 1000;

interface CeoCapitalPanelProps {
  mode?: "all" | "desk" | "treasury";
  corpId: string;
  corporation: CorporationDetail;
  currentTurn: number;
  myCashOnHand: number;
  myCurrencyBalances?: Partial<Record<string, number>>;
  onRefresh: () => void;
  editShareBuybackMode: "instant" | "escrow";
  setEditShareBuybackMode: (val: "instant" | "escrow") => void;
  editEscrowFundingPerTurn: string;
  setEditEscrowFundingPerTurn: (val: string) => void;
  saving: boolean;
  buybackError?: string;
  buybackSuccess?: string;
  onSaveSettings: () => void;
  onOpenTreasury?: () => void;
}

/** Funding, buyback escrow and holdings: the CEO's money levers. */
export default function CeoCapitalPanel({
  mode = "all",
  corpId,
  corporation,
  currentTurn,
  myCashOnHand,
  myCurrencyBalances,
  onRefresh,
  editShareBuybackMode,
  setEditShareBuybackMode,
  editEscrowFundingPerTurn,
  setEditEscrowFundingPerTurn,
  saving,
  buybackError,
  buybackSuccess,
  onSaveSettings,
  onOpenTreasury,
}: CeoCapitalPanelProps) {
  const money = useCorpMoney(corporation.liquidCurrencyCode, corporation.countryId);
  const [fundModal, setFundModal] = useState<{ cooldownRemaining: number } | null>(null);

  const isPublic = !corporation.isPrivate && !corporation.countryOwnerId;

  const hasReserve = corporation.operatingReserveBalance !== undefined;
  const reserveBalance = corporation.operatingReserveBalance ?? 0;
  const escrowBalance = corporation.shareEscrowBalance ?? 0;
  const showBuybackEscrow =
    isPublic && !(corporation.equityMarketPoolActive === true && escrowBalance === 0);
  const showDeskTreasuryLink =
    mode === "desk" && !!onOpenTreasury && (reserveBalance > 0 || escrowBalance !== 0);

  function openFundCompany() {
    // Issuance cooldown mirrors useShareTrading: 24h after the last issuance.
    const remaining = corporation.lastShareIssuance
      ? Math.max(
          0,
          ISSUANCE_COOLDOWN_MS - (Date.now() - new Date(corporation.lastShareIssuance).getTime())
        )
      : 0;
    setFundModal({ cooldownRemaining: remaining });
  }

  const showDesk = mode === "all" || mode === "desk";
  const showTreasury = mode === "all" || mode === "treasury";

  const treasuryContent = showTreasury ? (
    <>
      {hasReserve && (
        <OperatingReservePanel
          key={corpId}
          corpId={corpId}
          corporation={corporation}
          onRefresh={onRefresh}
        />
      )}

      {showBuybackEscrow && (
        <ShareBuybackEscrowPanel
          corpId={corpId}
          corporation={corporation}
          currentTurn={currentTurn}
          editShareBuybackMode={editShareBuybackMode}
          setEditShareBuybackMode={setEditShareBuybackMode}
          editEscrowFundingPerTurn={editEscrowFundingPerTurn}
          setEditEscrowFundingPerTurn={setEditEscrowFundingPerTurn}
          saving={saving}
          saveError={buybackError}
          saveSuccess={buybackSuccess}
          onSaveSettings={onSaveSettings}
          onRefresh={onRefresh}
        />
      )}
    </>
  ) : null;

  return (
    <div className="space-y-6">
      {showDesk && (
        <>
          <DenseSection title="Funding">
            {isPublic && (
              <div className="flex items-center justify-between gap-3 py-1">
                <p className="text-body-sm text-muted">
                  Buy newly issued shares to move personal cash in. The company keeps the 15%
                  premium.
                </p>
                <SmallButton onClick={openFundCompany}>Fund company</SmallButton>
              </div>
            )}
            {corporation.isPrivate && (
              <CapitalInjectionPanel
                corpId={corpId}
                corporation={corporation}
                onRefresh={onRefresh}
              />
            )}
            <div className="flex items-center justify-between gap-3 border-t border-card-border/60 py-1.5">
              <p className="text-body-sm text-muted">Stocks and bonds the corporation holds.</p>
              <Link
                href={`/portfolio?corp=${encodeURIComponent(corpId)}`}
                className="shrink-0 text-body-sm text-foreground underline decoration-card-border underline-offset-2 hover:decoration-foreground"
              >
                Open portfolio
              </Link>
            </div>
            {showDeskTreasuryLink && (
              <div className="border-t border-card-border/60 py-1">
                <KVList>
                  {reserveBalance > 0 && (
                    <KVRow
                      label="Operating reserve"
                      value={money.fmt(reserveBalance)}
                      action={<SmallButton onClick={onOpenTreasury}>Manage</SmallButton>}
                    />
                  )}
                  {escrowBalance !== 0 && (
                    <KVRow
                      label="Buyback escrow"
                      value={money.fmt(escrowBalance)}
                      action={<SmallButton onClick={onOpenTreasury}>Manage</SmallButton>}
                    />
                  )}
                </KVList>
              </div>
            )}
          </DenseSection>
        </>
      )}

      {showTreasury &&
        (mode === "treasury" ? (
          hasReserve || showBuybackEscrow ? (
            <div
              className={
                hasReserve && showBuybackEscrow
                  ? "grid gap-x-8 gap-y-6 xl:grid-cols-2"
                  : "space-y-6"
              }
            >
              {treasuryContent}
            </div>
          ) : (
            <DenseSection title="Treasury reserves">
              <p className="py-2 text-body-sm text-muted">
                No operating reserve or legacy buyback escrow is configured for this corporation.
              </p>
            </DenseSection>
          )
        ) : (
          treasuryContent
        ))}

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
    </div>
  );
}
