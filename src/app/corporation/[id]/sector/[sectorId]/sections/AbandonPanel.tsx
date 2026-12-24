"use client";

import { SmallButton } from "@/components/corporation/dense/DenseKit";
import { useCurrency } from "@/contexts/CurrencyContext";
import { settledSectorRevenuePerTurn } from "../settledRevenue";
import type { SectorData, Financials, CorporationRef } from "../types";
import type { CurrencyCode } from "@/lib/constants/currencies";

interface AbandonPanelProps {
  sector: SectorData;
  financials: Financials | null;
  corporation: CorporationRef;
  abandonConfirm: boolean;
  abandoning: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  onShowConfirm: () => void;
}

export default function AbandonPanel({
  sector,
  financials,
  corporation,
  abandonConfirm,
  abandoning,
  onConfirm,
  onCancel,
  onShowConfirm,
}: AbandonPanelProps) {
  const { formatAmount, toInternalFrom } = useCurrency();
  const liquidCode = (corporation.liquidCurrencyCode as CurrencyCode | undefined) ?? undefined;
  const fmtMoney = (value: number) =>
    formatAmount(liquidCode ? toInternalFrom(value, liquidCode) : value, liquidCode);
  if (!abandonConfirm) {
    return (
      <div className="border-t border-error/40 pt-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-body-sm font-semibold text-error">Abandon sector</h3>
            <p className="mt-0.5 text-body-sm text-muted">
              An NPP operator takes over most of its built plants. This cannot be undone.
            </p>
          </div>
          <SmallButton tone="danger" onClick={onShowConfirm}>
            Abandon
          </SmallButton>
        </div>
      </div>
    );
  }

  return (
    <div className="border-t border-error/40 pt-4">
      <div className="space-y-3">
        <p className="text-body-sm font-medium text-error">
          Abandon {sector.sectorLabel} in {sector.stateName}?
        </p>
        <p className="text-body-sm text-muted">
          {financials
            ? `You give up ${fmtMoney(settledSectorRevenuePerTurn(financials))}/turn in revenue, the settled figure on the sector overview.`
            : "This cannot be undone."}
        </p>
        <ul className="list-disc space-y-1 pl-4 text-body-sm text-muted">
          <li>
            Cash: abandoning pays nothing for built plants. Build orders not yet delivered are
            cancelled and refunded at 75% of what you paid.
          </li>
          <li>
            Plants: an NPP operator takes over most of the built plants; the rest stop and the
            market reopens to builders.
          </li>
          <li>Workers: the sector&apos;s jobs end with it. No severance is paid.</li>
          <li>Unsold stock: stock held at the sector is lost. It is not sold or paid out.</li>
          <li>
            Contracts: a defence contract moves to the NPP operator when it can hold it. An
            extraction concession moves only if you have no other extraction plant in that state.
          </li>
        </ul>
        <div className="flex items-center gap-2">
          <SmallButton tone="danger" onClick={onConfirm} disabled={abandoning}>
            {abandoning ? "Abandoning..." : "Confirm abandon"}
          </SmallButton>
          <SmallButton onClick={onCancel} disabled={abandoning}>
            Cancel
          </SmallButton>
        </div>
      </div>
    </div>
  );
}
