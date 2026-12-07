"use client";

import { useState } from "react";
import { useCurrency } from "@/contexts/CurrencyContext";
import { apiErrorText } from "@/lib/errors/catalog";
import { formatMarketingStrength, roundMarketingStrength } from "@/lib/utils/formattersCore";
import type { CorporationDetail } from "../CorporationPageTypes";
import {
  CORPORATION_RENAME_COST,
  CORPORATION_RENAME_MS_PENALTY,
  CORPORATION_RENAME_COOLDOWN_TURNS,
} from "@/lib/constants/corporations";

export function RenameCorporationSection({
  corporation,
  corpId,
  onRefresh,
}: {
  corporation: CorporationDetail;
  corpId: string;
  onRefresh: () => void;
}) {
  const { formatAmount } = useCurrency();
  const [newName, setNewName] = useState("");
  const [showConfirm, setShowConfirm] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [renameError, setRenameError] = useState("");
  const [renameSuccess, setRenameSuccess] = useState("");

  const cooldownRemaining =
    corporation.lastRenameTurn != null
      ? Math.max(
          0,
          corporation.lastRenameTurn + CORPORATION_RENAME_COOLDOWN_TURNS - corporation.currentTurn
        )
      : 0;
  const onCooldown = cooldownRemaining > 0;

  const msPenaltyAmount = roundMarketingStrength(
    corporation.marketingStrength * CORPORATION_RENAME_MS_PENALTY
  );
  const costDisplay = formatAmount(CORPORATION_RENAME_COST);
  const msAfterRename = roundMarketingStrength(corporation.marketingStrength - msPenaltyAmount);

  const nameValid = newName.trim().length >= 2 && newName.trim().length <= 60;
  const isSameName = newName.trim() === corporation.name;

  function handlePreview() {
    setRenameError("");
    setRenameSuccess("");
    setShowConfirm(true);
  }

  async function handleConfirmRename() {
    setRenaming(true);
    setRenameError("");
    setRenameSuccess("");
    try {
      const res = await fetch(`/api/corporations/${corpId}/rename`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: newName.trim() }),
      });
      const data = await res.json();
      if (!res.ok) {
        setRenameError(apiErrorText(data, "Failed to rename corporation"));
      } else {
        setRenameSuccess(`Corporation renamed to "${newName.trim()}"`);
        setNewName("");
        setShowConfirm(false);
        onRefresh();
      }
    } catch {
      setRenameError("Network error");
    } finally {
      setRenaming(false);
    }
  }

  return (
    <section>
      <h3 className="text-body-lg font-semibold text-foreground mb-1">Rename corporation</h3>
      <p className="text-body-sm text-muted mb-3">
        Change your corporation&apos;s name. This costs{" "}
        <strong className="text-foreground">{costDisplay}</strong> from liquid capital and{" "}
        <strong className="text-foreground">
          {Math.round(CORPORATION_RENAME_MS_PENALTY * 100)}%
        </strong>{" "}
        of current marketing strength.
      </p>

      {renameError && (
        <div className="mb-3 rounded-sm border border-error/30 bg-error/10 p-3 text-body text-error">
          {renameError}
        </div>
      )}
      {renameSuccess && (
        <div className="mb-3 rounded-sm border border-success/30 bg-success/10 p-3 text-body text-success">
          {renameSuccess}
        </div>
      )}

      {onCooldown && (
        <p className="mb-3 text-body-sm text-warning">
          Rename on cooldown ({cooldownRemaining} turn{cooldownRemaining === 1 ? "" : "s"}{" "}
          remaining).
        </p>
      )}

      <div className="space-y-3">
        <div>
          <label className="block text-body font-medium text-foreground mb-1">
            New name
            <input
              type="text"
              value={newName}
              onChange={(e) => {
                setNewName(e.target.value);
                setShowConfirm(false);
                setRenameError("");
                setRenameSuccess("");
              }}
              placeholder={corporation.name}
              maxLength={60}
              disabled={onCooldown || renaming}
              className="w-full rounded-sm border border-card-border bg-background px-3 py-2 text-body focus:border-primary/60 focus:outline-none disabled:opacity-50"
            />
          </label>
          <p className="mt-1 text-body-sm text-muted">2 to 60 characters</p>
        </div>

        {!showConfirm ? (
          <button
            type="button"
            onClick={handlePreview}
            disabled={!nameValid || isSameName || onCooldown || renaming}
            className="rounded-sm border border-card-border px-4 py-2 text-body font-medium text-foreground hover:bg-card-elevated transition-colors disabled:opacity-50"
          >
            Preview rename cost
          </button>
        ) : (
          <div className="rounded-sm border border-warning/30 bg-warning/5 p-4 space-y-2">
            <p className="text-body font-medium text-foreground">Confirm rename</p>
            <p className="text-body-sm text-muted">
              <strong className="text-foreground">&quot;{corporation.name}&quot;</strong>
              {" → "}
              <strong className="text-foreground">&quot;{newName.trim()}&quot;</strong>
            </p>
            <ul className="text-body-sm text-muted space-y-1">
              <li>
                Liquid capital cost: <strong className="text-foreground">{costDisplay}</strong>
              </li>
              <li>
                Marketing strength: {formatMarketingStrength(corporation.marketingStrength)} pts →{" "}
                <strong className="text-foreground">
                  {formatMarketingStrength(msAfterRename)} pts
                </strong>{" "}
                <span className="text-error">
                  (-{formatMarketingStrength(msPenaltyAmount)} pts)
                </span>
              </li>
            </ul>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                onClick={handleConfirmRename}
                disabled={renaming}
                className="rounded-sm bg-primary px-4 py-2 text-body font-medium text-primary-foreground hover:bg-primary/90 transition-colors disabled:bg-card-border disabled:text-muted disabled:hover:bg-card-border"
              >
                {renaming ? "Renaming..." : "Confirm rename"}
              </button>
              <button
                type="button"
                onClick={() => setShowConfirm(false)}
                disabled={renaming}
                className="rounded-sm border border-card-border px-4 py-2 text-body font-medium text-foreground hover:bg-card-elevated transition-colors disabled:opacity-50"
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
