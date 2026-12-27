"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { useCurrency } from "@/contexts/CurrencyContext";
import {
  plantRetirementEffect,
  type PlantRetirementQuote,
} from "@/lib/corporations/rules/plantRetirement";
import { facilityPlural, facilitySingular } from "@/lib/constants/facilityVocabulary";
import type { OperatingSectorType } from "@/lib/constants/corporationsClient";
import { fmtUnits } from "../lib/plants";

interface RetirePlantsDialogProps {
  quote: PlantRetirementQuote;
  sectorType: OperatingSectorType;
  busy: boolean;
  error: string;
  onClose: () => void;
  onRetire: (count: number, snapshot: string) => Promise<boolean>;
}

export default function RetirePlantsDialog({
  quote,
  sectorType,
  busy,
  error,
  onClose,
  onRetire,
}: RetirePlantsDialogProps) {
  const [count, setCount] = useState("1");
  const { formatAmount } = useCurrency();
  const numberOfPlants = Number(count);
  const effect = plantRetirementEffect(quote, numberOfPlants);
  const facilities = facilityPlural(sectorType);
  const remainingLabel = effect?.remainingPlants === 1 ? facilitySingular(sectorType) : facilities;

  async function confirm() {
    if (!effect || busy) return;
    if (await onRetire(numberOfPlants, quote.snapshot)) onClose();
  }

  return (
    <Modal open onClose={onClose} title={`Retire ${facilities}`} maxWidthClass="max-w-md">
      <div className="space-y-4 p-5">
        <p className="text-body-sm text-muted">
          Retirement permanently removes installed capacity.
        </p>
        <label className="block text-body-sm font-medium" htmlFor="retire-facility-count">
          Number to retire
        </label>
        <input
          id="retire-facility-count"
          className="w-28 rounded-md border border-card-border bg-background px-3 py-2"
          type="number"
          min={1}
          max={quote.builtPlants - 1}
          step={1}
          value={count}
          disabled={busy}
          onChange={(event) => setCount(event.target.value)}
        />
        {effect && (
          <dl className="space-y-2 text-body-sm">
            <div className="flex justify-between gap-4">
              <dt>Remaining {facilities}</dt>
              <dd>
                {effect.remainingPlants} {remainingLabel}
              </dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt>Remaining installed capacity</dt>
              <dd>{fmtUnits(effect.remainingUnits)} units</dd>
            </div>
            {effect.removedBookValueAnchor != null && (
              <div className="flex justify-between gap-4">
                <dt>Book value removed</dt>
                <dd>{formatAmount(effect.removedBookValueAnchor)}</dd>
              </div>
            )}
          </dl>
        )}
        {error && (
          <p role="alert" className="text-body-sm text-error">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            onClick={() => void confirm()}
            disabled={!effect || busy}
            isLoading={busy}
          >
            Confirm retirement
          </Button>
        </div>
      </div>
    </Modal>
  );
}
