"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Card } from "@/components/ui/Card";
import { apiErrorText } from "@/lib/errors/catalog";
import { formatCount, formatMoney } from "@/lib/ui/numbers";
import type {
  WarMediationView,
  WarResponseRow,
  WarResponseView,
} from "@/lib/military/queries/warResponse";
import { WorldResponseActions } from "./WorldResponseActions";

export type SendResponse = (url: string, payload: unknown, okText: string) => Promise<void>;

function deeds(row: WarResponseRow): string[] {
  return [
    ...row.aid.map((a) => `sent ${formatMoney(a.dollars, { compact: true })} to ${a.toName}`),
    ...(row.sanctions.length > 0 ? [`has an embargo on ${row.sanctions.join(" and ")}`] : []),
    ...(row.peopleSheltered >= 1
      ? [`took in ${formatCount(Math.round(row.peopleSheltered))} refugees`]
      : []),
    ...(row.peopleAwaited >= 1
      ? [`offered refuge to up to ${formatCount(Math.round(row.peopleAwaited))} people`]
      : []),
    ...(row.mediations > 0
      ? [`proposed ${row.mediations} peace ${row.mediations === 1 ? "package" : "packages"}`]
      : []),
  ];
}

const STATUS_TEXT: Record<WarMediationView["status"], string> = {
  pending: "Waiting for signatures",
  accepted: "Signed",
  rejected: "Refused",
  expired: "Lapsed",
};

/** What the rest of the world has done about this war, and the viewer's own options. */
export function WorldResponsePanel({ view }: { view: WarResponseView }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; bad: boolean } | null>(null);

  const send: SendResponse = async (url, payload, okText) => {
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMessage({ text: apiErrorText(body, "That was refused."), bad: true });
        return;
      }
      const refusedBy = body?.mediation?.status === "rejected";
      setMessage({
        text: body?.warResolved
          ? "Both governments signed. The war is over."
          : refusedBy
            ? "The package was refused."
            : okText,
        bad: false,
      });
      router.refresh();
    } catch {
      setMessage({ text: "Could not reach the server.", bad: true });
    } finally {
      setBusy(false);
    }
  };

  if (view.rows.length === 0 && view.mediations.length === 0 && !view.actions) return null;

  return (
    <Card title="The world's response">
      {view.rows.length === 0 ? (
        <p className="text-body-sm text-muted">No country outside the war has acted yet.</p>
      ) : (
        <ul className="space-y-1 text-body-sm">
          {view.rows.map((row) => (
            <li key={row.countryId}>
              <span className="font-semibold">{row.name}</span>{" "}
              <span className="text-muted">{deeds(row).join(", ")}.</span>
            </li>
          ))}
        </ul>
      )}

      {view.mediations.length > 0 && (
        <div className="mt-4 space-y-3 border-t border-card-border pt-3">
          <h3 className="text-body-sm font-semibold">Peace packages</h3>
          {view.mediations.map((m) => (
            <div key={m.id} className="text-body-sm">
              <p>
                <span className="font-semibold">{m.mediatorName}</span>{" "}
                <span className="text-muted">
                  {STATUS_TEXT[m.status]}
                  {m.rejectedByName ? ` by ${m.rejectedByName}` : ""}
                  {m.status === "pending" ? `, ${m.turnsLeft} turns left` : ""}
                </span>
              </p>
              <p>{m.summary}</p>
              <ul className="list-disc pl-5 text-muted">
                {m.terms.map((term) => (
                  <li key={term}>{term}</li>
                ))}
              </ul>
              {m.status === "pending" && (
                <p className="text-muted">
                  {[m.sideA, m.sideB]
                    .map((s) => `${s.name}: ${s.signed ? "signed" : "not signed"}`)
                    .join(", ")}
                </p>
              )}
              {m.canAnswer && (
                <div className="mt-2 flex gap-2">
                  {(["accept", "reject"] as const).map((action) => (
                    <button
                      key={action}
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        send(
                          "/api/world/diplomacy/mediation",
                          { mediationId: m.id, action },
                          "Signed. The other government still has to sign."
                        )
                      }
                      className="rounded border border-card-border px-3 py-1.5 disabled:opacity-50"
                    >
                      {action === "accept" ? "Sign" : "Refuse"}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {view.actions && (
        <WorldResponseActions
          conflictId={view.conflictId}
          actions={view.actions}
          busy={busy}
          send={send}
        />
      )}
      {message && (
        <p
          role="status"
          className={`mt-3 text-body-sm ${message.bad ? "text-error" : "text-success"}`}
        >
          {message.text}
        </p>
      )}
    </Card>
  );
}
