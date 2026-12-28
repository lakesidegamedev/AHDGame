"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { apiErrorText } from "@/lib/errors/catalog";
import { formatMoney, formatPercent } from "@/lib/ui/numbers";
import {
  DEFAULT_EXIT_TERMS,
  baseLeasePayment,
  computeExitFiscalPreview,
  negotiationConsentModifier,
  type ExitSide,
  type ExitTerms,
} from "@/lib/referendum/rules/exitNegotiation";
import type {
  CrisisResponseChoice,
  NationalCrisisChoice,
  RegionalCrisisChoice,
} from "@/lib/referendum/rules/sovereigntyCrisis";
import type { ExitTalksView } from "@/lib/referendum/queries/exitTalksView";

const card = "rounded-2xl border border-card-border bg-card p-6 shadow-card";
const field =
  "w-full rounded-lg border border-card-border bg-card-elevated px-3 py-2 text-body-sm text-foreground";
const primary =
  "rounded-md bg-primary px-4 py-2 text-body-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50";
const secondary =
  "rounded-md border border-card-border px-4 py-2 text-body-sm font-medium text-foreground hover:bg-card-elevated disabled:opacity-50";

type Choice<K extends keyof ExitTerms> = { value: ExitTerms[K]; label: string; effect: string };

const CURRENCY: Choice<"currencyTransition">[] = [
  {
    value: "shared_currency_2yr",
    label: "Formal currency union",
    effect: "The parent stands behind the shared currency, so lenders stay calm.",
  },
  {
    value: "keep_union_peg",
    label: "Use the currency without a union",
    effect: "Nobody backs the new country, so it starts with higher borrowing costs.",
  },
];
const BASES: Choice<"militaryBaseLease">[] = [
  {
    value: "lease_5yr",
    label: "Five year lease",
    effect: "The parent pays five years of rent on independence day.",
  },
  {
    value: "joint_command",
    label: "Joint command",
    effect: "The new country stays in its parent's military alliance.",
  },
  {
    value: "evacuate",
    label: "Close the bases",
    effect: "No rent, and the new country leaves the parent's military alliance.",
  },
];
const TRADE: Choice<"tradeRegime">[] = [
  { value: "fta", label: "Free trade", effect: "No tariffs between the two countries." },
  {
    value: "customs_union",
    label: "Customs union",
    effect: "No tariffs between them, and the new country starts with its parent's tariffs.",
  },
  {
    value: "standard_border",
    label: "Ordinary border",
    effect: "Tariffs apply once the transition ends.",
  },
];
const TRANSITIONS: ExitTerms["transitionTurns"][] = [12, 24, 48];

const NATIONAL_CHOICES: { value: NationalCrisisChoice; label: string; effect: string }[] = [
  {
    value: "return_to_talks",
    label: "Return to talks",
    effect: "Talks reopen if the region agrees.",
  },
  {
    value: "special_autonomy_settlement",
    label: "Offer an autonomy settlement",
    effect: "Ends the bid for independence if the region accepts.",
  },
  {
    value: "authorize_confirming_ballot",
    label: "Hold a confirming ballot",
    effect: "The region votes again. This does not need the region's agreement.",
  },
  {
    value: "constitutional_court_referral",
    label: "Go to the courts",
    effect: "Raises tension, borrowing costs and desire for independence a little.",
  },
  {
    value: "funding_freeze_pressure",
    label: "Freeze regional funding",
    effect: "Raises tension, borrowing costs and desire for independence sharply.",
  },
];
const REGIONAL_CHOICES: { value: RegionalCrisisChoice; label: string; effect: string }[] = [
  {
    value: "return_to_talks",
    label: "Return to talks",
    effect: "Talks reopen if the national government agrees.",
  },
  {
    value: "accept_autonomy_settlement",
    label: "Accept autonomy",
    effect: "Ends the bid if the national government offers a settlement.",
  },
  {
    value: "call_general_strike_appeal",
    label: "Call for a general strike",
    effect: "Raises tension, borrowing costs and desire for independence.",
  },
  {
    value: "tax_withholding_protest",
    label: "Withhold taxes",
    effect: "Raises tension, borrowing costs and desire for independence sharply.",
  },
  {
    value: "unilateral_declaration_vote",
    label: "Vote on a unilateral declaration",
    effect: "The most confrontational choice. Tension rises the most.",
  },
];

const turns = (count: number) => `${count} ${count === 1 ? "turn" : "turns"}`;

/** The table where a region that voted to leave and its parent settle the terms. */
export function ExitTalksPanel({ view }: { view: ExitTalksView }) {
  const [side, setSide] = useState<ExitSide | null>(view.sides[0] ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();

  async function send(body: Record<string, unknown>) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/country/${view.countryId.toLowerCase()}/referendum/${view.referendumId}/negotiate`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...body, ...(side ? { side } : {}) }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(apiErrorText(data, "The other side did not receive that."));
        return;
      }
      router.refresh();
    } catch {
      setError("Could not reach the server.");
    } finally {
      setBusy(false);
    }
  }

  const sideName = (value: ExitSide) => (value === "national" ? view.parentName : view.regionName);

  return (
    <section className={card} aria-label={view.crisis ? "Sovereignty crisis" : "Exit terms"}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-body-lg font-semibold text-foreground">
          {view.crisis ? "Sovereignty crisis" : "Exit terms"}
        </h2>
        {view.sides.length > 1 && (
          <label className="flex items-center gap-2 text-body-sm text-muted">
            Speaking for
            <select
              className={field}
              value={side ?? ""}
              onChange={(e) => setSide(e.target.value as ExitSide)}
            >
              {view.sides.map((value) => (
                <option key={value} value={value}>
                  {sideName(value)}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {error && (
        <p className="mb-3 text-body-sm text-error" role="alert">
          {error}
        </p>
      )}
      {view.crisis ? (
        <CrisisRoom view={view} side={side} busy={busy} send={send} sideName={sideName} />
      ) : (
        <TermsTable
          key={view.negotiation?.revision ?? 0}
          view={view}
          side={side}
          busy={busy}
          send={send}
          sideName={sideName}
        />
      )}
    </section>
  );
}

interface RoomProps {
  view: ExitTalksView;
  side: ExitSide | null;
  busy: boolean;
  send: (body: Record<string, unknown>) => Promise<void>;
  sideName: (side: ExitSide) => string;
}

function TermsTable({ view, side, busy, send, sideName }: RoomProps) {
  const talks = view.negotiation;
  const offered = talks?.terms ?? DEFAULT_EXIT_TERMS;
  const [terms, setTerms] = useState<ExitTerms>(offered);
  const canEdit = side != null && talks?.status !== "agreed";
  const set = <K extends keyof ExitTerms>(key: K, value: ExitTerms[K]) =>
    setTerms((current) => ({ ...current, [key]: value }));
  const changed = (Object.keys(offered) as (keyof ExitTerms)[]).some(
    (key) => terms[key] !== offered[key]
  );
  const accepted = {
    national: talks != null && talks.acceptedBy.nationalRevision === talks.revision,
    regional: talks != null && talks.acceptedBy.regionalRevision === talks.revision,
  };
  const left = talks ? Math.max(0, talks.deadlineTurn - view.currentTurn) : 0;

  const split = computeExitFiscalPreview({
    terms,
    parentDebtPrincipal: view.basis.debt,
    parentTreasuryCash: view.basis.cash,
    regionGdpShare: view.basis.gdpShare,
  });
  const rent = baseLeasePayment({
    terms,
    parentDefenseLine: view.basis.defenseLine,
    gdpShare: view.basis.gdpShare,
    parentCash: split.parentCashRemaining,
  });
  const support = negotiationConsentModifier(terms);
  const money = (amount: number) =>
    formatMoney(amount, { symbol: view.currencySymbol, compact: true });

  return (
    <div className="space-y-4">
      <p className="text-body-sm text-muted">
        {talks?.status === "agreed"
          ? "Both governments agreed these terms. They take effect if parliament consents."
          : `Both governments must accept the same terms. ${
              left > 0 ? `${turns(left)} left before talks break down.` : "Time has run out."
            }`}
      </p>

      <div className="grid gap-4 sm:grid-cols-2">
        <ShareField
          label="Share of national debt"
          value={terms.debtSharePct}
          max={200}
          disabled={!canEdit}
          onChange={(value) => set("debtSharePct", value)}
        />
        <ShareField
          label="Share of treasury cash"
          value={terms.treasuryAssetSplitPct}
          max={150}
          disabled={!canEdit}
          onChange={(value) => set("treasuryAssetSplitPct", value)}
        />
        <ChoiceField
          label="Trade"
          options={TRADE}
          value={terms.tradeRegime}
          disabled={!canEdit}
          onChange={(value) => set("tradeRegime", value)}
        />
        <ChoiceField
          label="Military bases"
          options={BASES}
          value={terms.militaryBaseLease}
          disabled={!canEdit}
          onChange={(value) => set("militaryBaseLease", value)}
        />
        <ChoiceField
          label="Currency"
          options={CURRENCY}
          value={terms.currencyTransition}
          disabled={!canEdit}
          onChange={(value) => set("currencyTransition", value)}
        />
        <label className="block text-body-sm text-muted">
          Transition
          <select
            className={`${field} mt-1`}
            value={terms.transitionTurns}
            disabled={!canEdit}
            onChange={(e) =>
              set("transitionTurns", Number(e.target.value) as ExitTerms["transitionTurns"])
            }
          >
            {TRANSITIONS.map((count) => (
              <option key={count} value={count}>
                {turns(count)}
              </option>
            ))}
          </select>
          <span className="mt-1 block">Trade stays free of tariffs until this ends.</span>
        </label>
      </div>

      <dl className="grid gap-3 border-t border-card-border pt-4 text-body-sm sm:grid-cols-2">
        <Row label={`Debt ${view.regionName} takes on`} value={money(split.successorDebt)} />
        <Row label={`Cash ${view.regionName} receives`} value={money(split.successorCash)} />
        <Row label="Base rent paid up front" value={money(rent)} />
        <Row
          label="Effect on the consent vote"
          value={support >= 0 ? `${support} points easier` : `${-support} points harder`}
        />
      </dl>

      {talks && talks.status !== "agreed" && (
        <p className="text-body-sm text-muted">
          {sideName("national")}: {accepted.national ? "accepts" : "has not accepted"}.{" "}
          {sideName("regional")}: {accepted.regional ? "accepts" : "has not accepted"}.
        </p>
      )}

      {canEdit && side && (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className={primary}
            disabled={busy || changed || !talks || accepted[side]}
            onClick={() => send({ action: "accept", expectedRevision: talks?.revision })}
          >
            {accepted[side] ? "You accepted these terms" : "Accept these terms"}
          </button>
          <button
            type="button"
            className={secondary}
            disabled={busy || !changed}
            onClick={() =>
              send({ action: "counter", expectedRevision: talks?.revision ?? 0, terms })
            }
          >
            Offer changed terms
          </button>
          <ConfirmButton
            busy={busy}
            label="End the talks"
            confirm="Confirm: cancel independence"
            onConfirm={() => send({ action: "withdraw", expectedRevision: talks?.revision })}
          />
        </div>
      )}
    </div>
  );
}

function CrisisRoom({ view, side, busy, send, sideName }: RoomProps) {
  const crisis = view.crisis;
  const [choice, setChoice] = useState<CrisisResponseChoice>("return_to_talks");
  if (!crisis) return null;
  const options = side === "national" ? NATIONAL_CHOICES : REGIONAL_CHOICES;
  const current = options.find((option) => option.value === choice) ?? options[0];
  const left = Math.max(0, crisis.deadlineTurn - view.currentTurn);
  const label = (who: ExitSide, value?: CrisisResponseChoice) =>
    (who === "national" ? NATIONAL_CHOICES : REGIONAL_CHOICES).find((o) => o.value === value)
      ?.label ?? "no answer yet";
  return (
    <div className="space-y-4">
      <p className="text-body-sm text-muted">
        {crisis.trigger === "consent_bill_rejected"
          ? "Parliament rejected the exit bill."
          : "Talks ran out of time without a deal."}{" "}
        The bid for independence is cancelled in {turns(left)} unless the two governments find a way
        out.
      </p>
      <dl className="grid gap-3 text-body-sm sm:grid-cols-3">
        <Row label="Tension" value={formatPercent(crisis.escalationLevel, 0)} />
        <Row label={sideName("national")} value={label("national", crisis.nationalChoice)} />
        <Row label={sideName("regional")} value={label("regional", crisis.regionalChoice)} />
      </dl>
      <p className="text-body-sm text-muted">
        At 85% tension the standoff becomes a national crisis and slows the region&apos;s economy.
      </p>
      {side && (
        <div className="space-y-2">
          <label className="block text-body-sm text-muted">
            Your response
            <select
              className={`${field} mt-1`}
              value={current.value}
              onChange={(e) => setChoice(e.target.value as CrisisResponseChoice)}
            >
              {options.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <p className="text-body-sm text-muted">{current.effect}</p>
          <button
            type="button"
            className={primary}
            disabled={busy}
            onClick={() => send({ action: "crisis_response", choice: current.value })}
          >
            Send this response
          </button>
        </div>
      )}
    </div>
  );
}

function ShareField({
  label,
  value,
  max,
  disabled,
  onChange,
}: {
  label: string;
  value: number;
  max: number;
  disabled: boolean;
  onChange: (value: number) => void;
}) {
  return (
    <label className="block text-body-sm text-muted">
      {label}
      <span className="ml-2 font-semibold text-foreground">{formatPercent(value, 0)}</span>
      <input
        type="range"
        className="mt-2 w-full"
        min={0}
        max={max}
        step={5}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      <span className="block">100% is a fair share for the size of its economy.</span>
    </label>
  );
}

function ChoiceField<K extends keyof ExitTerms>({
  label,
  options,
  value,
  disabled,
  onChange,
}: {
  label: string;
  options: Choice<K>[];
  value: ExitTerms[K];
  disabled: boolean;
  onChange: (value: ExitTerms[K]) => void;
}) {
  return (
    <label className="block text-body-sm text-muted">
      {label}
      <select
        className={`${field} mt-1`}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value as ExitTerms[K])}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      <span className="mt-1 block">{options.find((option) => option.value === value)?.effect}</span>
    </label>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-muted">{label}</dt>
      <dd className="font-semibold text-foreground">{value}</dd>
    </div>
  );
}

function ConfirmButton({
  busy,
  label,
  confirm,
  onConfirm,
}: {
  busy: boolean;
  label: string;
  confirm: string;
  onConfirm: () => void;
}) {
  const [armed, setArmed] = useState(false);
  return (
    <button
      type="button"
      className={secondary}
      disabled={busy}
      onClick={() => (armed ? onConfirm() : setArmed(true))}
    >
      {armed ? confirm : label}
    </button>
  );
}
