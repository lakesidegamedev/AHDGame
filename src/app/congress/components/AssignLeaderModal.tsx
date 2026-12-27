"use client";

import { useId } from "react";
import { Modal } from "@/components/ui/Modal";
import { formatPartyState } from "./CongressShared";

type ChamberMember = {
  id: string;
  name: string;
  state: string;
  party: string;
  partyName?: string;
};

export function AssignLeaderModal({
  assigningRole,
  roleLabel,
  chamberMembers,
  membersStatus,
  assignCharacterId,
  assignLoading,
  assignError,
  onRetryMembers,
  onCharacterChange,
  onCancel,
  onSubmit,
}: {
  assigningRole: string | null;
  roleLabel: string;
  chamberMembers: ChamberMember[];
  membersStatus: "loading" | "ready" | "error";
  assignCharacterId: string;
  assignLoading: boolean;
  assignError: string;
  onRetryMembers: () => void;
  onCharacterChange: (id: string) => void;
  onCancel: () => void;
  onSubmit: () => void;
}) {
  const memberSelectId = useId();
  const canSelect = membersStatus === "ready" && chamberMembers.length > 0 && !assignLoading;
  return (
    <Modal
      open={Boolean(assigningRole)}
      title="Assign leader"
      onClose={onCancel}
      maxWidthClass="max-w-sm"
    >
      <div className="space-y-4">
        <p className="text-body-sm text-muted">{roleLabel}</p>
        <div>
          <label htmlFor={memberSelectId} className="mb-1 block text-body-sm">
            Chamber member
          </label>
          <select
            id={memberSelectId}
            value={assignCharacterId}
            onChange={(e) => onCharacterChange(e.target.value)}
            disabled={!canSelect}
            className="w-full rounded-lg border border-card-border bg-background px-3 py-2 text-body"
          >
            <option value="">Select a member</option>
            {chamberMembers.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name} {formatPartyState(m.party, m.state, m.partyName)}
              </option>
            ))}
          </select>
        </div>
        {membersStatus === "loading" && (
          <p role="status" className="text-body-sm text-muted">
            Loading chamber members...
          </p>
        )}
        {membersStatus === "ready" && chamberMembers.length === 0 && (
          <p className="text-body-sm text-muted">No eligible chamber members.</p>
        )}
        {membersStatus === "error" && (
          <div className="text-body-sm text-error">
            <p role="alert">Could not load chamber members.</p>
            <button type="button" className="mt-1 underline" onClick={onRetryMembers}>
              Retry
            </button>
          </div>
        )}
        {assignError && (
          <p role="alert" className="text-body-sm text-error">
            {assignError}
          </p>
        )}
        <div className="flex gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="flex-1 rounded-lg border border-card-border py-2 text-body text-muted"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onSubmit}
            disabled={!canSelect || !assignCharacterId}
            className="flex-1 rounded-lg bg-primary py-2 text-body text-primary-foreground disabled:bg-card-border disabled:text-muted"
          >
            {assignLoading ? "Saving…" : "Assign"}
          </button>
        </div>
      </div>
    </Modal>
  );
}
