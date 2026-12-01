"use client";

import { useState } from "react";

export function ConfidenceBillControl({
  designated,
  active,
  canDesignate,
  onDesignate,
}: {
  designated?: boolean;
  active?: boolean;
  canDesignate?: boolean;
  onDesignate: () => void;
}) {
  const [confirm, setConfirm] = useState(false);
  return (
    <>
      {designated && (
        <div className="rounded-lg border border-warning/30 bg-warning/10 p-4 text-body">
          {active
            ? "The Prime Minister designated this bill a confidence matter. If the Commons defeats it, the government falls."
            : "This bill was designated a confidence matter. The designation is no longer active."}
        </div>
      )}
      {canDesignate && (
        <div className="rounded-lg border border-card-border p-4 text-body space-y-3">
          <p>
            Designating this bill a confidence matter means your government falls if the Commons
            defeats it. Members may change their votes while voting remains open.
          </p>
          {confirm ? (
            <div className="flex gap-3">
              <button
                className="rounded bg-primary px-4 py-2 text-white"
                onClick={() => {
                  setConfirm(false);
                  onDesignate();
                }}
              >
                Confirm designation
              </button>
              <button
                className="rounded border border-card-border px-4 py-2"
                onClick={() => setConfirm(false)}
              >
                Cancel
              </button>
            </div>
          ) : (
            <button
              className="rounded border border-card-border px-4 py-2"
              onClick={() => setConfirm(true)}
            >
              Designate confidence matter
            </button>
          )}
        </div>
      )}
    </>
  );
}
