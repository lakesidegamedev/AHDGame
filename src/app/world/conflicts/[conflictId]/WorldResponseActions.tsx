"use client";

import { useState, type ReactNode } from "react";
import type { WarResponseView } from "@/lib/military/queries/warResponse";
import { TURNS_PER_YEAR } from "@/lib/constants/calendar";
import type { SendResponse } from "./WorldResponsePanel";

const field =
  "mt-1 block w-full rounded border border-card-border bg-card px-2 py-1.5 text-body-sm";
const button =
  "mt-2 rounded border border-card-border px-3 py-1.5 text-body-sm font-semibold disabled:opacity-50";

const EMBARGO_TURNS = 24;
const ARMS_LIMIT_TURNS = 5 * TURNS_PER_YEAR;

function Labelled({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="mt-2 block text-body-sm text-muted">
      {label}
      {children}
    </label>
  );
}

function Role({ title, blurb, children }: { title: string; blurb: string; children: ReactNode }) {
  return (
    <div>
      <h4 className="text-body-sm font-semibold">{title}</h4>
      <p className="text-body-sm text-muted">{blurb}</p>
      {children}
    </div>
  );
}

function CountrySelect({
  value,
  onChange,
  options,
}: {
  value: string;
  onChange: (id: string) => void;
  options: { id: string; name: string }[];
}) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} className={field}>
      {options.map((o) => (
        <option key={o.id} value={o.id}>
          {o.name}
        </option>
      ))}
    </select>
  );
}

/** The four things a country outside the war can do about it. */
export function WorldResponseActions({
  conflictId,
  actions,
  busy,
  send,
}: {
  conflictId: string;
  actions: NonNullable<WarResponseView["actions"]>;
  busy: boolean;
  send: SendResponse;
}) {
  const { belligerents, principals } = actions;
  const [aidTo, setAidTo] = useState(belligerents[0]?.id ?? "");
  const [aidMillions, setAidMillions] = useState("50");
  const [aidPurpose, setAidPurpose] = useState("materiel_support");
  const [target, setTarget] = useState(belligerents[0]?.id ?? "");
  const [payer, setPayer] = useState("");
  const [amountMillions, setAmountMillions] = useState("100");
  const [limited, setLimited] = useState("");
  const [summary, setSummary] = useState("");
  const nameOf = (id: string) => belligerents.find((b) => b.id === id)?.name ?? id;

  function propose() {
    const clauses = [
      ...(payer ? [{ kind: "indemnity", payer, amount: Number(amountMillions) * 1_000_000 }] : []),
      ...(limited ? [{ kind: "demilitarisation", turns: ARMS_LIMIT_TURNS }] : []),
    ];
    return send(
      "/api/world/diplomacy/mediation",
      {
        conflictId,
        clauses: clauses.length > 0 ? clauses : [{ kind: "white_peace" }],
        ...(limited ? { demilitarises: limited } : {}),
        summary,
      },
      "Package proposed. Both governments have to sign it."
    );
  }

  return (
    <div className="mt-4 border-t border-card-border pt-3">
      <h3 className="text-body-sm font-semibold">What {actions.countryName} can do</h3>
      <div className="mt-2 grid gap-5 md:grid-cols-2">
        {actions.canNegotiate && (
          <Role
            title="Send money or arms"
            blurb="Paid from your treasury and converted into their currency. One transfer can be up to 2% of your GDP."
          >
            <Labelled label="Send to">
              <CountrySelect value={aidTo} onChange={setAidTo} options={belligerents} />
            </Labelled>
            <Labelled label="Use">
              <select
                value={aidPurpose}
                onChange={(e) => setAidPurpose(e.target.value)}
                className={field}
              >
                <option value="materiel_support">Arms money, into their defence account</option>
                <option value="expeditionary_grant">General aid, into their treasury</option>
              </select>
            </Labelled>
            <Labelled label="Amount in millions of dollars">
              <input
                type="number"
                min={1}
                value={aidMillions}
                onChange={(e) => setAidMillions(e.target.value)}
                className={field}
              />
            </Labelled>
            <button
              type="button"
              className={button}
              disabled={busy || !(Number(aidMillions) > 0)}
              onClick={() =>
                send(
                  "/api/world/diplomacy/lend-lease",
                  {
                    toCountry: aidTo,
                    amountAnchor: Number(aidMillions) * 1_000_000,
                    purpose: aidPurpose,
                    note: `War support for ${nameOf(aidTo)}`,
                    conflictId,
                  },
                  `Sent to ${nameOf(aidTo)}.`
                )
              }
            >
              Send
            </button>
          </Role>
        )}

        {actions.canNegotiate && actions.refugeFromName && (
          <Role
            title={`Take in refugees from ${actions.refugeFromName}`}
            blurb="People move to your regions next turn, within your migration limits and asylum law. You pay for their services for 24 turns."
          >
            <div className="flex flex-wrap gap-2">
              {(
                [
                  ["limited", "Up to 0.1% of your population"],
                  ["open", "Up to 0.3% of your population"],
                ] as const
              ).map(([scale, label]) => (
                <button
                  key={scale}
                  type="button"
                  className={button}
                  disabled={busy}
                  onClick={() =>
                    send(
                      "/api/world/conflicts",
                      { conflictId, scale },
                      "Refuge offered. The first arrivals come next turn."
                    )
                  }
                >
                  {label}
                </button>
              ))}
            </div>
          </Role>
        )}

        {actions.canSanction && (
          <Role
            title="Embargo a side"
            blurb={`Stops all trade both ways for ${EMBARGO_TURNS} turns. Uses one of your cabinet actions, and your own firms lose that trade too.`}
          >
            <Labelled label="Country">
              <CountrySelect value={target} onChange={setTarget} options={belligerents} />
            </Labelled>
            <button
              type="button"
              className={button}
              disabled={busy}
              onClick={() =>
                send(
                  "/api/world/trade/embargoes",
                  {
                    sourceCountry: actions.countryId,
                    targetCountry: target,
                    commodity: "all",
                    direction: "both",
                    mode: "block",
                    durationTurns: EMBARGO_TURNS,
                  },
                  `Embargo on ${nameOf(target)} is in force.`
                )
              }
            >
              Impose embargo
            </button>
          </Role>
        )}

        {actions.canNegotiate && principals.length === 2 && (
          <Role
            title="Mediate"
            blurb="Offer both governments a way out. If both sign, the war ends on these terms. Tired and losing governments are the most likely to sign."
          >
            <Labelled label="Reparations">
              <select value={payer} onChange={(e) => setPayer(e.target.value)} className={field}>
                <option value="">Nobody pays</option>
                {principals.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} pays
                  </option>
                ))}
              </select>
            </Labelled>
            {payer && (
              <Labelled label={`Amount in millions, in ${nameOf(payer)}'s currency`}>
                <input
                  type="number"
                  min={1}
                  value={amountMillions}
                  onChange={(e) => setAmountMillions(e.target.value)}
                  className={field}
                />
              </Labelled>
            )}
            <Labelled label="Arms limit">
              <select
                value={limited}
                onChange={(e) => setLimited(e.target.value)}
                className={field}
              >
                <option value="">No limit</option>
                {principals.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} buys no new arms for {ARMS_LIMIT_TURNS} turns
                  </option>
                ))}
              </select>
            </Labelled>
            <Labelled label="Your message to both governments">
              <textarea
                value={summary}
                maxLength={600}
                rows={2}
                onChange={(e) => setSummary(e.target.value)}
                className={field}
              />
            </Labelled>
            <button
              type="button"
              className={button}
              disabled={
                busy || summary.trim().length < 4 || (payer !== "" && !(Number(amountMillions) > 0))
              }
              onClick={propose}
            >
              Propose peace
            </button>
          </Role>
        )}
      </div>
    </div>
  );
}
