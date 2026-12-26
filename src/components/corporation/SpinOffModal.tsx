"use client";

import { apiErrorText } from "@/lib/errors/catalog";
import { useState } from "react";
import { useCurrency } from "@/contexts/CurrencyContext";
import {
  OPERATING_SECTOR_TYPE_LABELS,
  type OperatingSectorType,
} from "@/lib/constants/corporationsClient";
import {
  spinOffCostAnchor,
  SPIN_OFF_COOLDOWN_TURNS,
} from "@/lib/corporations/subsidiaries/constants";
import { PlayerSelector } from "@/components/PlayerSelector";
import { useDialogA11y } from "@/components/ui/useDialogA11y";
import type { SectorDetail } from "./CorporationPageTypes";

export interface TransferableTechOption {
  id: string;
  name: string;
  decadeLabel: string;
  lane: "generic" | "sector";
  sectorType?: string;
  minimumAnchor: number;
}

interface SpinOffModalProps {
  corporationId: string;
  sectors: SectorDetail[];
  subsidiaries?: Array<{ _id: string; name: string; ownershipPct: number }>;
  /** Turns left on the parent's spin-off cooldown; 0 when a spin-off is ready. */
  cooldownTurnsRemaining?: number;
  /** The parent's primary operating sector type, for filtering tech-lane nodes. */
  parentSectorType?: string;
  /** Parent technology the new subsidiary may inherit. */
  transferableTech?: TransferableTechOption[];
  onClose: () => void;
  onSpunOff: (newCorporationId: string) => void;
}

/**
 * Spin off one of the parent's sector types into a new wholly-owned private
 * subsidiary. The new corp is run by a different player or an NPP caretaker.
 */
export function SpinOffModal({
  corporationId,
  sectors,
  subsidiaries = [],
  cooldownTurnsRemaining = 0,
  parentSectorType,
  transferableTech = [],
  onClose,
  onSpunOff,
}: SpinOffModalProps) {
  const { dialogProps, titleId } = useDialogA11y(onClose);
  const { formatAmount } = useCurrency();

  const sectorOptions = Array.from(new Set(sectors.map((s) => s.sectorType)));
  const [sectorType, setSectorType] = useState<string>(sectorOptions[0] ?? "");
  const [additionalTypes, setAdditionalTypes] = useState<string[]>([]);
  const [scope, setScope] = useState<"all" | "selected">("all");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [destinationId, setDestinationId] = useState("");
  const [success, setSuccess] = useState("");
  const [name, setName] = useState("");
  const [tickerSymbol, setTickerSymbol] = useState("");
  const [startingCashText, setStartingCashText] = useState("");
  const [transferTech, setTransferTech] = useState(false);
  const [excludedTechIds, setExcludedTechIds] = useState<string[]>([]);
  const [techPremiumText, setTechPremiumText] = useState("");
  const [ceoType, setCeoType] = useState<"npp" | "character">("npp");
  const [selected, setSelected] = useState<{ id: string; name: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const selectedTypes = [sectorType, ...additionalTypes];
  const available = sectors.filter((s) => selectedTypes.includes(s.sectorType));
  const chosen = scope === "all" ? available : available.filter((s) => selectedIds.includes(s._id));
  const groups = new Map<string, { name: string; operations: SectorDetail[] }>();
  for (const sector of available) {
    const key = JSON.stringify([sector.countryId ?? "", sector.stateId]);
    const group = groups.get(key) ?? {
      name: sector.countryId ? `${sector.stateName} (${sector.countryId})` : sector.stateName,
      operations: [],
    };
    group.operations.push(sector);
    groups.set(key, group);
  }
  const labels = new Map<string, string>();
  for (const group of groups.values()) {
    const sorted = [...group.operations].sort((a, b) => a._id.localeCompare(b._id));
    sorted.forEach((sector, index) => {
      const name = sector.displayName?.trim() || sector.sectorLabel;
      labels.set(sector._id, sorted.length > 1 ? `${name} (operation ${index + 1})` : name);
    });
  }
  const selectedCount = chosen.length;
  const estimatedCostAnchor = spinOffCostAnchor(selectedCount);
  const onCooldown = cooldownTurnsRemaining > 0;
  const eligibleTech = transferableTech.filter(
    (node) =>
      node.lane === "generic" || selectedTypes.includes(node.sectorType ?? parentSectorType ?? "")
  );
  const selectedTechNodes = eligibleTech.filter((node) => !excludedTechIds.includes(node.id));
  const techMinimumAnchor = selectedTechNodes.reduce((sum, node) => sum + node.minimumAnchor, 0);

  async function handleSubmit() {
    setBusy(true);
    setErr("");
    try {
      const parsedStartingCash = Number(startingCashText.replace(/,/g, "").trim());
      const startingCashLocal =
        !destinationId && Number.isFinite(parsedStartingCash) && parsedStartingCash > 0
          ? Math.round(parsedStartingCash)
          : undefined;
      const parsedTechPremium = Number(techPremiumText.replace(/,/g, "").trim());
      const techPremiumLocal =
        !destinationId &&
        transferTech &&
        Number.isFinite(parsedTechPremium) &&
        parsedTechPremium > 0
          ? Math.round(parsedTechPremium)
          : undefined;
      const transferTechNodeIds =
        !destinationId && transferTech && selectedTechNodes.length > 0
          ? selectedTechNodes.map((node) => node.id)
          : undefined;
      const res = await fetch(`/api/corporations/${corporationId}/subsidiary/spin-off`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sectorType,
          ...(destinationId ? { destinationCorporationId: destinationId } : {}),
          ...(additionalTypes.length ? { sectorTypes: selectedTypes } : {}),
          ...(scope === "selected" ? { sectorIds: chosen.map((s) => s._id) } : {}),
          name: name.trim(),
          tickerSymbol: tickerSymbol.trim() || undefined,
          ...(startingCashLocal != null ? { startingCashLocal } : {}),
          ...(transferTechNodeIds ? { transferTechNodeIds } : {}),
          ...(techPremiumLocal != null ? { techTransferPremiumLocal: techPremiumLocal } : {}),
          appointedCeoType: ceoType,
          ...(ceoType === "character" ? { appointedCeoCharacterId: selected?.id } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErr(apiErrorText(data, "Spin-off failed"));
        return;
      }
      if (data.pending)
        setSuccess(
          "Transfer proposed. The subsidiary CEO must review and accept it in the Deals tab."
        );
      else onSpunOff(data.newCorporationId);
    } catch {
      setErr("Network error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      {...dialogProps}
    >
      <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-xl border border-card-border bg-card p-5 space-y-4">
        <h2 id={titleId} className="text-body-lg font-bold text-foreground">
          Spin off a subsidiary
        </h2>
        <p className="text-body-sm text-muted">
          Move operations into a new, wholly-owned private corporation run by a different CEO.
          Choose its primary sector and any additional sector types. Estimated cost:{" "}
          {formatAmount(estimatedCostAnchor)}
          {selectedCount > 0 && (
            <>
              {" "}
              ({selectedCount} sector{selectedCount === 1 ? "" : "s"} moved)
            </>
          )}
          .
        </p>

        <p
          className={`rounded-lg border px-3 py-2 text-body-sm ${
            onCooldown
              ? "border-error/40 bg-error/10 text-error"
              : "border-warning/40 bg-warning/10 text-warning"
          }`}
        >
          {onCooldown
            ? `Spin-off is on cooldown for ${cooldownTurnsRemaining} more turn${
                cooldownTurnsRemaining === 1 ? "" : "s"
              }.`
            : `A spin-off starts a ${SPIN_OFF_COOLDOWN_TURNS} turn cooldown before you can spin off again.`}
        </p>

        {subsidiaries.length > 0 && (
          <div className="flex flex-col gap-1">
            <label htmlFor="spin-destination" className="text-body-sm text-muted">
              Destination
            </label>
            <select
              id="spin-destination"
              value={destinationId}
              onChange={(event) => setDestinationId(event.target.value)}
              className="rounded-lg border border-card-border bg-card-elevated px-3 py-2 text-body"
            >
              <option value="">Create a new subsidiary</option>
              {subsidiaries.map((sub) => (
                <option key={sub._id} value={sub._id}>
                  {sub.name}
                </option>
              ))}
            </select>
            <p className="text-body-sm text-muted">
              Existing recipients must be wholly owned. A player CEO must accept the sites and their
              loans.
            </p>
          </div>
        )}
        <div className="flex flex-col gap-1">
          <label className="text-body-sm text-muted">Sector type</label>
          <select
            value={sectorType}
            onChange={(e) => {
              setSectorType(e.target.value);
              setAdditionalTypes((types) => types.filter((type) => type !== e.target.value));
              setSelectedIds([]);
            }}
            className="rounded-lg border border-card-border bg-card-elevated px-3 py-2 text-body"
          >
            {sectorOptions.map((type) => (
              <option key={type} value={type}>
                {OPERATING_SECTOR_TYPE_LABELS[type as OperatingSectorType] ?? type} (
                {sectors.filter((s) => s.sectorType === type).length})
              </option>
            ))}
          </select>
        </div>

        {sectorOptions.length > 1 && (
          <fieldset className="space-y-2">
            <legend className="text-body-sm text-muted">Additional sector types</legend>
            {sectorOptions
              .filter((type) => type !== sectorType)
              .map((type) => (
                <label key={type} className="flex items-center gap-2 text-body-sm">
                  <input
                    type="checkbox"
                    checked={additionalTypes.includes(type)}
                    onChange={(event) => {
                      setAdditionalTypes((types) =>
                        event.target.checked
                          ? [...types, type]
                          : types.filter((item) => item !== type)
                      );
                      setSelectedIds((ids) =>
                        event.target.checked
                          ? ids
                          : ids.filter(
                              (id) =>
                                !sectors.some(
                                  (sector) => sector._id === id && sector.sectorType === type
                                )
                            )
                      );
                    }}
                  />
                  {OPERATING_SECTOR_TYPE_LABELS[type as OperatingSectorType] ?? type}
                </label>
              ))}
          </fieldset>
        )}

        <fieldset className="space-y-2">
          <legend className="text-body-sm text-muted">Operations to move</legend>
          <label className="flex items-center gap-2">
            <input
              type="radio"
              name="spinOffScope"
              checked={scope === "all"}
              onChange={() => setScope("all")}
            />{" "}
            All operations in selected types
          </label>
          <label className="flex items-center gap-2">
            <input
              type="radio"
              name="spinOffScope"
              checked={scope === "selected"}
              onChange={() => setScope("selected")}
            />{" "}
            Choose locations
          </label>
          {scope === "selected" && (
            <div className="max-h-40 overflow-y-auto space-y-2">
              {Array.from(groups.entries()).map(([key, group]) => {
                const groupIds = group.operations.map((s) => s._id);
                const allSelected = groupIds.every((id) => selectedIds.includes(id));
                return (
                  <fieldset key={key}>
                    <legend className="font-semibold">{group.name}</legend>
                    <button
                      type="button"
                      className="text-body-sm underline"
                      onClick={() =>
                        setSelectedIds((ids) =>
                          allSelected
                            ? ids.filter((id) => !groupIds.includes(id))
                            : Array.from(new Set([...ids, ...groupIds]))
                        )
                      }
                    >
                      {allSelected
                        ? `Deselect all in ${group.name}`
                        : `Select all in ${group.name}`}
                    </button>
                    {group.operations.map((s) => (
                      <label key={s._id} className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={selectedIds.includes(s._id)}
                          onChange={(e) =>
                            setSelectedIds((ids) =>
                              e.target.checked ? [...ids, s._id] : ids.filter((id) => id !== s._id)
                            )
                          }
                        />{" "}
                        {labels.get(s._id)}
                      </label>
                    ))}
                  </fieldset>
                );
              })}
            </div>
          )}
          <p className="text-body-sm text-muted">
            Selected operations: {selectedCount}. Secured construction loans follow their sites to
            the receiving corporation.
          </p>
          {chosen.length === 0 ? (
            <p className="text-body-sm text-muted">
              No operations selected. Choose at least one location to continue.
            </p>
          ) : (
            <details className="text-body-sm text-muted">
              <summary>Review selected operations ({selectedCount})</summary>
              <ul className="max-h-40 overflow-y-auto">
                {chosen.map((s) => (
                  <li key={s._id}>
                    {s.stateName}
                    {s.countryId ? ` (${s.countryId})` : ""}: {labels.get(s._id)}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </fieldset>

        {!destinationId && (
          <>
            <div className="flex flex-col gap-1">
              <label className="text-body-sm text-muted">New corporation name</label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={80}
                className="rounded-lg border border-card-border bg-card-elevated px-3 py-2 text-body"
              />
            </div>

            <div className="flex flex-col gap-1">
              <label className="text-body-sm text-muted">Ticker (optional)</label>
              <input
                type="text"
                value={tickerSymbol}
                onChange={(e) => setTickerSymbol(e.target.value.toUpperCase())}
                maxLength={5}
                className="rounded-lg border border-card-border bg-card-elevated px-3 py-2 text-body"
              />
            </div>

            <div className="flex flex-col gap-1">
              <label htmlFor="spin-starting-cash" className="text-body-sm text-muted">
                Starting working capital (optional, parent currency)
              </label>
              <input
                id="spin-starting-cash"
                type="number"
                min={0}
                step={1000}
                value={startingCashText}
                onChange={(e) => setStartingCashText(e.target.value)}
                placeholder="0"
                className="rounded-lg border border-card-border bg-card-elevated px-3 py-2 font-mono text-body tabular-nums"
              />
              <p className="text-body-sm text-muted">
                Up to 25% of parent post-fee cash, transferred immediately so the new subsidiary can
                operate from turn 1.
              </p>
            </div>

            {eligibleTech.length > 0 && (
              <div className="space-y-2 rounded-lg border border-card-border p-3">
                <label className="flex items-center gap-2 text-body">
                  <input
                    type="checkbox"
                    checked={transferTech}
                    onChange={(e) => {
                      setTransferTech(e.target.checked);
                      if (e.target.checked) setExcludedTechIds([]);
                    }}
                  />
                  Transfer unlocked technology to the new subsidiary
                </label>
                <p className="text-body-sm text-muted">
                  Your corporation permanently relinquishes every transferred technology and must
                  re-research and buy it again if desired. The subsidiary pays at least its research
                  cost value ({formatAmount(techMinimumAnchor)}) from its starting working capital.
                </p>
                {transferTech && (
                  <>
                    <details className="text-body-sm text-muted" open>
                      <summary className="cursor-pointer font-medium text-foreground">
                        {selectedTechNodes.length === eligibleTech.length
                          ? `${selectedTechNodes.length} ${selectedTechNodes.length === 1 ? "technology" : "technologies"} will transfer`
                          : `${selectedTechNodes.length} of ${eligibleTech.length} technologies will transfer`}
                      </summary>
                      <ul className="mt-1 max-h-40 space-y-1 overflow-y-auto">
                        {eligibleTech.map((node) => {
                          const checked = !excludedTechIds.includes(node.id);
                          return (
                            <li key={node.id} className="flex items-center justify-between gap-2">
                              <label className="flex items-center gap-2">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={(event) =>
                                    setExcludedTechIds((prev) =>
                                      event.target.checked
                                        ? prev.filter((id) => id !== node.id)
                                        : [...prev, node.id]
                                    )
                                  }
                                />
                                <span>
                                  {node.decadeLabel}: {node.name}
                                </span>
                              </label>
                              <span className="font-mono text-body-sm text-muted">
                                {formatAmount(node.minimumAnchor)}
                              </span>
                            </li>
                          );
                        })}
                      </ul>
                    </details>
                    <div className="flex flex-col gap-1">
                      <label htmlFor="spin-tech-premium" className="text-body-sm text-muted">
                        Optional premium above the minimum (parent currency)
                      </label>
                      <input
                        id="spin-tech-premium"
                        type="number"
                        min={0}
                        step={1000}
                        value={techPremiumText}
                        onChange={(e) => setTechPremiumText(e.target.value)}
                        placeholder="0"
                        className="rounded-lg border border-card-border bg-card-elevated px-3 py-2 font-mono text-body tabular-nums"
                      />
                    </div>
                  </>
                )}
              </div>
            )}

            <div className="space-y-2">
              <label className="flex items-center gap-2 text-body">
                <input
                  type="radio"
                  name="spinoffCeo"
                  checked={ceoType === "npp"}
                  onChange={() => setCeoType("npp")}
                />
                NPP executive (auto-selected)
              </label>
              <label className="flex items-center gap-2 text-body">
                <input
                  type="radio"
                  name="spinoffCeo"
                  checked={ceoType === "character"}
                  onChange={() => setCeoType("character")}
                />
                Player character
              </label>
              {ceoType === "character" && (
                <div className="space-y-2">
                  <PlayerSelector
                    placeholder="Search for a player by name…"
                    onSelect={(c) => {
                      setSelected({ id: c.id, name: c.name });
                      setErr("");
                    }}
                  />
                  {selected && (
                    <p className="text-body-sm text-muted">
                      Selected:{" "}
                      <span className="font-semibold text-foreground">{selected.name}</span>
                    </p>
                  )}
                </div>
              )}
            </div>
          </>
        )}
        {success && <p className="text-body-sm text-success">{success}</p>}
        {err && <p className="text-body-sm text-error">{err}</p>}

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-card-border px-3 py-1.5 text-body-sm font-semibold"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleSubmit}
            disabled={
              busy ||
              onCooldown ||
              !sectorType ||
              !!success ||
              selectedCount === 0 ||
              (!destinationId && name.trim().length === 0) ||
              (!destinationId && ceoType === "character" && !selected)
            }
            className="rounded-lg bg-primary px-3 py-1.5 text-body-sm font-semibold text-primary-foreground hover:bg-primary/90 disabled:bg-card-border disabled:text-muted disabled:hover:bg-card-border"
          >
            {busy
              ? "Working…"
              : onCooldown
                ? `Cooldown: ${cooldownTurnsRemaining} turns`
                : destinationId
                  ? "Transfer sites"
                  : "Spin off"}
          </button>
        </div>
      </div>
    </div>
  );
}
