"use client";

import { useState, type CSSProperties } from "react";
import { useRouter } from "next/navigation";
import { MIL_COLOR, MIL_FONT } from "../military/theme";
import { apiErrorText } from "@/lib/errors/catalog";
import {
  FRONT_ORDER_TABLE,
  MAX_REGIONS_PER_FRONT,
  MAX_THEATER_FRONTS,
  suggestFronts,
  type FrontGeneralOrder,
} from "@/lib/military/rules/theaterFronts";

const mono = MIL_FONT.mono;
const ORDERS = Object.keys(FRONT_ORDER_TABLE) as FrontGeneralOrder[];

export interface FrontPlanView {
  regions: { id: string; name: string }[];
  generals: { id: string; name: string }[];
  fronts: {
    id: string;
    name: string;
    regionIds: string[];
    weight: number;
    orders: Record<string, FrontGeneralOrder>;
  }[];
}

const pct = (mult: number) => {
  const change = Math.round((mult - 1) * 100);
  return `${change >= 0 ? "+" : ""}${change}%`;
};

const orderHint = (order: FrontGeneralOrder) => {
  const row = FRONT_ORDER_TABLE[order];
  return `Attack ${pct(row.attackMult)}, defense ${pct(row.defenseMult)}, ground gained ${pct(row.advanceMult)}`;
};

const field: CSSProperties = {
  border: `1px solid ${MIL_COLOR.border}`,
  background: MIL_COLOR.inset,
  color: MIL_COLOR.text,
  borderRadius: 8,
  padding: "5px 8px",
  font: `500 10px ${mono}`,
  maxWidth: "100%",
};
const button: CSSProperties = {
  ...field,
  borderColor: MIL_COLOR.gold,
  color: MIL_COLOR.gold,
  padding: "7px 13px",
  cursor: "pointer",
};
const note: CSSProperties = {
  font: `500 10px ${mono}`,
  color: MIL_COLOR.textMuted,
  lineHeight: 1.6,
  margin: "0 0 10px",
};

/** Divide a war into fronts, then give each posted general a front and an order. */
export function TheaterFrontsPanel({
  theaterId,
  countryCode,
  positionId,
  plan,
}: {
  theaterId: string;
  countryCode: string;
  positionId: string;
  plan: FrontPlanView;
}) {
  const router = useRouter();
  const drawn = plan.fronts.length > 0;
  const minFronts = Math.min(
    MAX_THEATER_FRONTS,
    Math.max(1, Math.ceil(plan.regions.length / MAX_REGIONS_PER_FRONT))
  );
  const maxFronts = Math.min(MAX_THEATER_FRONTS, plan.regions.length);
  const [draft, setDraft] = useState(() =>
    suggestFronts(plan.regions, Math.max(minFronts, Math.min(3, maxFronts)))
  );
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; bad: boolean } | null>(null);

  async function send(payload: Record<string, unknown>, okText: string) {
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch(
        `/api/country/${countryCode}/executive/cabinet/${positionId}/battle/occupation`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ theaterId, ...payload }),
        }
      );
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setMessage({ text: apiErrorText(body, "Order refused."), bad: true });
        return;
      }
      setMessage({ text: okText, bad: false });
      router.refresh();
    } catch {
      setMessage({ text: "Could not reach the server.", bad: true });
    } finally {
      setBusy(false);
    }
  }

  if (plan.regions.length === 0) return null;

  const names = new Map(plan.regions.map((region) => [region.id.toUpperCase(), region.name]));
  const move = (regionId: string, frontId: string) =>
    setDraft((fronts) =>
      fronts.map((front) => {
        const rest = front.regionIds.filter((id) => id !== regionId);
        return { ...front, regionIds: front.id === frontId ? [...rest, regionId] : rest };
      })
    );
  const invalid = draft.some(
    (front) =>
      !front.name.trim() ||
      front.regionIds.length === 0 ||
      front.regionIds.length > MAX_REGIONS_PER_FRONT
  );

  return (
    <section
      aria-label="Fronts"
      style={{
        padding: "14px 16px",
        border: `1px solid ${MIL_COLOR.border}`,
        borderRadius: 12,
        background: MIL_COLOR.panel,
      }}
    >
      <div
        style={{
          font: `600 9px ${mono}`,
          letterSpacing: ".14em",
          color: MIL_COLOR.textFaint,
          marginBottom: 11,
        }}
      >
        FRONTS
      </div>
      {message && (
        <p style={{ ...note, color: message.bad ? "#ff5a3c" : MIL_COLOR.green }} role="status">
          {message.text}
        </p>
      )}

      {drawn ? (
        <>
          <p style={note}>
            Each posted general holds one front with one order. A front with more regions counts for
            more of the war.
          </p>
          {plan.generals.length === 0 && (
            <p style={note}>Post a general to this war before giving front orders.</p>
          )}
          {plan.generals.map((general) => {
            const current = plan.fronts.find((front) => front.orders[general.id]);
            return (
              <GeneralOrderRow
                key={`${general.id}:${current?.id ?? ""}:${current?.orders[general.id] ?? ""}`}
                name={general.name}
                fronts={plan.fronts}
                currentFrontId={current?.id}
                currentOrder={current?.orders[general.id]}
                busy={busy}
                onSave={(frontId, order) =>
                  send(
                    { action: "assign_front_general", frontId, generalId: general.id, order },
                    `${general.name} has new orders.`
                  )
                }
              />
            );
          })}
          <ul style={{ ...note, paddingLeft: 16, margin: "8px 0 0" }}>
            {plan.fronts.map((front) => (
              <li key={front.id}>
                {front.name} ({Math.round(front.weight * 100)}% of the war):{" "}
                {front.regionIds.map((id) => names.get(id.toUpperCase()) ?? id).join(", ")}
              </li>
            ))}
          </ul>
        </>
      ) : (
        <>
          <p style={note}>
            Divide this war into fronts so generals can attack in one place and hold in another.
            Both sides share the plan and it can only be drawn once.
          </p>
          <label style={{ ...note, display: "block" }}>
            Number of fronts{" "}
            <select
              value={draft.length}
              onChange={(e) => setDraft(suggestFronts(plan.regions, Number(e.target.value)))}
              style={field}
            >
              {Array.from({ length: maxFronts - minFronts + 1 }, (_, i) => minFronts + i).map(
                (count) => (
                  <option key={count} value={count}>
                    {count}
                  </option>
                )
              )}
            </select>
          </label>
          {draft.map((front) => (
            <div key={front.id} style={{ marginBottom: 12 }}>
              <input
                aria-label="Front name"
                value={front.name}
                maxLength={80}
                onChange={(e) =>
                  setDraft((fronts) =>
                    fronts.map((f) => (f.id === front.id ? { ...f, name: e.target.value } : f))
                  )
                }
                style={{ ...field, width: "100%", marginBottom: 6 }}
              />
              {front.regionIds.map((regionId) => (
                <label
                  key={regionId}
                  style={{
                    ...note,
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 8,
                    margin: "0 0 4px",
                  }}
                >
                  {names.get(regionId.toUpperCase()) ?? regionId}
                  <select
                    value={front.id}
                    onChange={(e) => move(regionId, e.target.value)}
                    style={field}
                  >
                    {draft.map((option) => (
                      <option key={option.id} value={option.id}>
                        {option.name}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
          ))}
          {invalid && (
            <p style={note}>
              Each front needs a name and between 1 and {MAX_REGIONS_PER_FRONT} regions.
            </p>
          )}
          <button
            type="button"
            disabled={busy || invalid}
            style={{ ...button, opacity: busy || invalid ? 0.5 : 1 }}
            onClick={() =>
              send({ action: "configure_fronts", fronts: draft }, "The fronts are drawn.")
            }
          >
            Draw these fronts
          </button>
        </>
      )}
    </section>
  );
}

function GeneralOrderRow({
  name,
  fronts,
  currentFrontId,
  currentOrder,
  busy,
  onSave,
}: {
  name: string;
  fronts: { id: string; name: string }[];
  currentFrontId?: string;
  currentOrder?: FrontGeneralOrder;
  busy: boolean;
  onSave: (frontId: string, order: FrontGeneralOrder) => void;
}) {
  const [frontId, setFrontId] = useState(currentFrontId ?? fronts[0]?.id ?? "");
  const [order, setOrder] = useState<FrontGeneralOrder>(currentOrder ?? "hold_fortify");
  const unchanged = frontId === currentFrontId && order === currentOrder;
  return (
    <div style={{ marginBottom: 12 }}>
      <div style={{ font: `600 11px ${mono}`, color: MIL_COLOR.text, marginBottom: 5 }}>
        {name}
        {!currentFrontId && (
          <span style={{ color: MIL_COLOR.amber, fontWeight: 500 }}> has no front</span>
        )}
      </div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <select
          aria-label={`Front for ${name}`}
          value={frontId}
          onChange={(e) => setFrontId(e.target.value)}
          style={field}
        >
          {fronts.map((front) => (
            <option key={front.id} value={front.id}>
              {front.name}
            </option>
          ))}
        </select>
        <select
          aria-label={`Order for ${name}`}
          value={order}
          onChange={(e) => setOrder(e.target.value as FrontGeneralOrder)}
          style={field}
        >
          {ORDERS.map((option) => (
            <option key={option} value={option}>
              {FRONT_ORDER_TABLE[option].label}
            </option>
          ))}
        </select>
        <button
          type="button"
          disabled={busy || unchanged}
          onClick={() => onSave(frontId, order)}
          style={{ ...button, opacity: busy || unchanged ? 0.5 : 1 }}
        >
          Give order
        </button>
      </div>
      <p style={{ ...note, margin: "5px 0 0" }}>{orderHint(order)}</p>
    </div>
  );
}
