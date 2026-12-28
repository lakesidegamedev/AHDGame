"use client";

import { Modal } from "@/components/ui/Modal";
import { NppNomineePicker } from "@/components/politics/NppNomineePicker";

export interface VacantSeatOption {
  seatNumber: number;
  hasPendingNomination: boolean;
}

export interface NominateCharacterOption {
  _id: string;
  name: string;
  party: string;
  homeState: string;
}

export interface NominatePartyOption {
  id: string;
  name: string;
}

export type NomineeMode = "character" | "npp" | "existing-npp";

/**
 * President-side SCOTUS nomination modal. Mirrors `CabinetNominateModal`
 * (src/app/whitehouse/cabinet/components): same modal shell, same
 * position to nominee shape, extended with seat-vacancy scoping SCOTUS needs
 * (9 numbered seats, not named positions) and the NPP legal scholar path.
 */
export function ScotusNominateModal({
  open,
  vacantSeats,
  characters,
  npps = [],
  parties,
  selectedSeatNumber,
  mode,
  selectedCharId,
  selectedNppId = "",
  selectedPartyId,
  rpMode = false,
  rpInstantConfirm = false,
  message,
  submitting,
  onSeatChange,
  onModeChange,
  onCharChange,
  onNppChange,
  onPartyChange,
  onRpInstantChange,
  onSubmit,
  onCancel,
}: {
  open: boolean;
  vacantSeats: VacantSeatOption[];
  characters: NominateCharacterOption[];
  npps?: NominateCharacterOption[];
  parties: NominatePartyOption[];
  selectedSeatNumber: number | null;
  mode: NomineeMode;
  selectedCharId: string;
  selectedNppId?: string;
  selectedPartyId: string;
  rpMode?: boolean;
  rpInstantConfirm?: boolean;
  message: string;
  submitting: boolean;
  onSeatChange: (seatNumber: number) => void;
  onModeChange: (mode: NomineeMode) => void;
  onCharChange: (id: string) => void;
  onNppChange?: (id: string) => void;
  onPartyChange: (id: string) => void;
  onRpInstantChange?: (value: boolean) => void;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  const canSubmit =
    selectedSeatNumber != null &&
    (mode === "character"
      ? !!selectedCharId
      : mode === "existing-npp"
        ? !!selectedNppId
        : !!selectedPartyId);

  return (
    <Modal open={open} title="Nominate a justice" onClose={onCancel}>
      <p className="text-body text-muted mb-4">
        Nominees require Senate confirmation. Nominate an existing player character, or request a
        generated NPP &quot;legal scholar&quot; of a party you choose.
      </p>

      <label htmlFor="scotus-seat" className="block text-body font-medium mb-2">
        Seat
      </label>
      <select
        id="scotus-seat"
        value={selectedSeatNumber ?? ""}
        onChange={(e) => onSeatChange(Number(e.target.value))}
        className="w-full rounded-lg border border-card-border bg-background px-3 py-2 text-body mb-4"
      >
        <option value="">Select vacant seat</option>
        {vacantSeats.map((s) => (
          <option key={s.seatNumber} value={s.seatNumber}>
            Seat #{s.seatNumber}
            {s.hasPendingNomination ? " (replace pending)" : ""}
          </option>
        ))}
        {vacantSeats.length === 0 && (
          <option value="" disabled>
            No vacant seats
          </option>
        )}
      </select>

      <fieldset className="mb-4">
        <legend className="block text-body font-medium mb-2">Nominee</legend>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => onModeChange("character")}
            aria-pressed={mode === "character"}
            className={`flex-1 rounded-lg border px-3 py-2 text-body font-medium transition-colors ${
              mode === "character"
                ? "border-primary/50 bg-primary/10 text-primary"
                : "border-card-border bg-card text-muted hover:bg-card-elevated"
            }`}
          >
            Player character
          </button>
          {npps.length > 0 && (
            <button
              type="button"
              onClick={() => onModeChange("existing-npp")}
              aria-pressed={mode === "existing-npp"}
              className={`flex-1 rounded-lg border px-3 py-2 text-body font-medium transition-colors ${
                mode === "existing-npp"
                  ? "border-primary/50 bg-primary/10 text-primary"
                  : "border-card-border bg-card text-muted hover:bg-card-elevated"
              }`}
            >
              Pick AI (NPP)
            </button>
          )}
          <button
            type="button"
            onClick={() => onModeChange("npp")}
            aria-pressed={mode === "npp"}
            className={`flex-1 rounded-lg border px-3 py-2 text-body font-medium transition-colors ${
              mode === "npp"
                ? "border-primary/50 bg-primary/10 text-primary"
                : "border-card-border bg-card text-muted hover:bg-card-elevated"
            }`}
          >
            Generate scholar
          </button>
        </div>
      </fieldset>

      {mode === "character" ? (
        <>
          <label htmlFor="scotus-nominee-char" className="block text-body font-medium mb-2">
            Character
          </label>
          <select
            id="scotus-nominee-char"
            value={selectedCharId}
            onChange={(e) => onCharChange(e.target.value)}
            className="w-full rounded-lg border border-card-border bg-background px-3 py-2 text-body mb-4"
          >
            <option value="">Select character</option>
            {characters.map((c) => (
              <option key={c._id} value={c._id}>
                {c.name} ({c.party}) - {c.homeState}
              </option>
            ))}
          </select>
        </>
      ) : mode === "existing-npp" ? (
        <div className="mb-4">
          <NppNomineePicker
            title="Pick an AI candidate"
            candidates={npps.map((n) => ({
              id: n._id,
              name: n.name,
              party: n.party || "Independent",
              ideologyLabel: n.homeState || "NPP",
              competence: 60,
              confirmationOdds: 60,
            }))}
            selectedId={selectedNppId || null}
            onSelect={(id) => onNppChange?.(id)}
            rpInstantLabel={rpMode ? "RP instant slot available" : null}
            emptyMessage="No eligible AI candidates found."
          />
        </div>
      ) : (
        <>
          <label htmlFor="scotus-nominee-party" className="block text-body font-medium mb-2">
            Party affiliation
          </label>
          <select
            id="scotus-nominee-party"
            value={selectedPartyId}
            onChange={(e) => onPartyChange(e.target.value)}
            className="w-full rounded-lg border border-card-border bg-background px-3 py-2 text-body mb-4"
          >
            <option value="">Select party</option>
            {parties.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <p className="text-body-sm text-muted mb-4">
            The generated candidate&apos;s personal positions come from this party&apos;s platform
            plus normal random variance, the same NPP-generation machinery used elsewhere. Their
            ideology is computed from their own generated positions, not yours.
          </p>
        </>
      )}

      {rpMode && onRpInstantChange && (
        <label className="mb-4 flex items-center gap-2 rounded-lg border border-primary/30 bg-primary/5 px-3 py-2 text-body-sm text-foreground">
          <input
            type="checkbox"
            checked={rpInstantConfirm}
            onChange={(e) => onRpInstantChange(e.target.checked)}
          />
          <span>
            RP mode: seat immediately without waiting for Senate vote (recorded in audit log).
          </span>
        </label>
      )}

      {message && (
        <p
          role="alert"
          className={`text-body mb-4 ${message.startsWith("✓") ? "text-success" : "text-error"}`}
        >
          {message}
        </p>
      )}
      <div className="flex justify-end gap-3">
        <button
          onClick={onCancel}
          className="rounded-lg border border-card-border px-4 py-2 text-body hover:bg-card-elevated"
        >
          Cancel
        </button>
        <button
          onClick={onSubmit}
          disabled={submitting || !canSubmit}
          className="rounded-lg bg-primary px-4 py-2 text-body font-medium text-primary-foreground hover:bg-primary/90 disabled:bg-card-border disabled:text-muted disabled:hover:bg-card-border"
        >
          {submitting ? "Nominating…" : "Nominate"}
        </button>
      </div>
    </Modal>
  );
}
