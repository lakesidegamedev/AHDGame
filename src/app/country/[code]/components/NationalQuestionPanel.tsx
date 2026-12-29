"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Avatar } from "@/components/Avatar";
import { CountryFlag } from "@/components/CountryFlag";
import { Card } from "@/components/ui/Card";
import type { CountryId } from "@/lib/constants/countriesCore";
import type {
  MoverView,
  NationalQuestionView,
  PastQuestionView,
} from "@/lib/nationalQuestion/view";
import {
  BAD_APPROVAL,
  GOOD_APPROVAL,
  type ChapterVerdict,
  type NationalEffects,
} from "@/lib/nationalQuestion/rules/chapters";
import type { QuestionSide } from "@/lib/nationalQuestion/rules/ladder";
import { fetchJson } from "@/lib/observability/fetchJson";
import { formatScore, formatTurns } from "@/lib/ui/numbers";

const TINT: Record<
  QuestionSide,
  {
    text: string;
    fill: string;
    end: string;
    ring: string;
    edge: string;
    tile: string;
    color: string;
  }
> = {
  left: {
    text: "text-info",
    fill: "bg-info",
    end: "bg-info/50",
    ring: "ring-info",
    edge: "border-info",
    tile: "border-info/40 bg-info/10",
    color: "var(--info)",
  },
  right: {
    text: "text-warning",
    fill: "bg-warning",
    end: "bg-warning/50",
    ring: "ring-warning",
    edge: "border-warning",
    tile: "border-warning/40 bg-warning/10",
    color: "var(--warning)",
  },
};
const SIDES = ["left", "right"] as const;

const STAGE = {
  balanced: "",
  leaning: "Leaning toward",
  committed: "Set on",
  extreme: "All in on",
};

const VERDICT: Record<ChapterVerdict, { ended: string; going: string; text: string }> = {
  good: { ended: "Ended well", going: "going well", text: "text-success" },
  mixed: { ended: "Mixed result", going: "mixed", text: "text-foreground" },
  bad: { ended: "Ended badly", going: "going badly", text: "text-error" },
};

/** Each side's color washes in from its own edge, stronger on the side now ahead. */
function wash(ahead: QuestionSide | null): string {
  const from = (side: QuestionSide) =>
    `radial-gradient(ellipse 65% 120% at ${side} bottom, color-mix(in srgb, ${TINT[side].color} ${side === ahead ? 34 : 14}%, transparent), transparent)`;
  return SIDES.map(from).join(", ");
}

/** Effects in words. The exact figures sit under "Exact figures". */
function inWords({ approval = 0, investorConfidence = 0 }: NationalEffects): string {
  const parts = [
    approval && (approval > 0 ? "voters approve" : "voters object"),
    investorConfidence && (investorConfidence > 0 ? "investors approve" : "investors worry"),
  ].filter((part): part is string => Boolean(part));
  const text = parts.join(", ");
  return text ? `${text.charAt(0).toUpperCase()}${text.slice(1)}` : "No lasting effect";
}

const signed = (value: number) => `${value > 0 ? "+" : ""}${formatScore(value)}`;

function figures({ approval, investorConfidence }: NationalEffects): string {
  const parts = [
    approval && `approval ${signed(approval)}`,
    investorConfidence && `investor confidence ${signed(investorConfidence)}`,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(", ") : "nothing";
}

/** Long waits read better in days: a turn is an hour. */
const wait = (turns: number) =>
  turns >= 48 ? `${Math.round(turns / 24)} days` : formatTurns(turns);

function forecast(view: NationalQuestionView): string {
  if (view.turnsToCrisis === null)
    return view.pull === 0 ? "Holding steady." : "Moving back toward the center.";
  return `If nothing changes, a crisis comes in about ${wait(view.turnsToCrisis)}.`;
}

function Mover({ mover, countryId }: { mover: MoverView; countryId: CountryId }) {
  return (
    <Link
      href={mover.href}
      className="group flex items-center gap-3 rounded-md py-1.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
    >
      {mover.holder ? (
        <Avatar
          url={mover.holder.avatarUrl}
          name={mover.holder.name}
          size="h-11 w-11"
          className={`ring-2 ${TINT[mover.side].ring}`}
        />
      ) : (
        <span
          className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-card-muted ring-2 ${TINT[mover.side].ring}`}
        >
          <CountryFlag country={countryId} size="lg" />
        </span>
      )}
      <span className="min-w-0">
        <span className="block text-body font-medium text-foreground underline-offset-4 group-hover:underline">
          {mover.holder?.name ?? mover.title}
        </span>
        <span className="block text-body-sm text-muted">
          {mover.role}. {mover.text}.
        </span>
      </span>
    </Link>
  );
}

function BalanceBar({ view, countryId }: { view: NationalQuestionView; countryId: CountryId }) {
  const at = 50 + view.position / 2;
  return (
    <div
      role="meter"
      aria-label={view.title}
      aria-valuemin={-100}
      aria-valuemax={100}
      aria-valuenow={Math.round(view.position)}
      aria-valuetext={stageText(view)}
      className="relative h-4 rounded-full bg-track"
    >
      <span className={`absolute inset-y-0 left-0 w-[10%] rounded-l-full ${TINT.left.end}`} />
      <span className={`absolute inset-y-0 right-0 w-[10%] rounded-r-full ${TINT.right.end}`} />
      <span
        className={`absolute inset-y-0 ${TINT[view.side ?? "left"].fill}`}
        style={{ left: `${Math.min(50, at)}%`, width: `${Math.abs(at - 50)}%` }}
      />
      <span className="absolute -inset-y-1 left-1/2 w-0.5 -translate-x-1/2 bg-foreground/60" />
      <span
        className="absolute top-1/2 flex h-9 w-9 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-foreground bg-card shadow-md"
        style={{ left: `clamp(1.125rem, ${at}%, calc(100% - 1.125rem))` }}
      >
        <CountryFlag country={countryId} size="md" />
      </span>
    </div>
  );
}

function stageText(view: NationalQuestionView): string {
  if (view.crisis) return `Crisis over ${view[view.crisis.side].toward}`;
  if (!view.side || view.zone === "balanced") return "Evenly balanced";
  return `${STAGE[view.zone]} ${view[view.side].toward}`;
}

function Choice({
  label,
  note,
  side,
  disabled = false,
  onChoose,
}: {
  label: string;
  note: string;
  /** The side this choice favors. Absent when it favors neither. */
  side?: QuestionSide;
  disabled?: boolean;
  /** Null when the viewer does not lead the country. */
  onChoose: (() => void) | null;
}) {
  const tile = `block w-full rounded-lg border px-4 py-3 text-left ${side ? TINT[side].tile : "border-card-border bg-card-muted"}`;
  const text = (
    <>
      <span className="block text-body font-semibold text-foreground">{label}</span>
      <span className="block text-body-sm text-muted">{note}</span>
    </>
  );
  if (!onChoose) return <div className={tile}>{text}</div>;
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onChoose}
      className={`${tile} transition hover:brightness-125 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:opacity-50 disabled:hover:brightness-100`}
    >
      {text}
    </button>
  );
}

function Decider({ view }: { view: NationalQuestionView }) {
  const { role, holder } = view.decider;
  if (!holder) return <p className="text-body-sm text-muted">{role}: vacant</p>;
  return (
    <Link href={holder.href} className="group flex shrink-0 items-center gap-2">
      <Avatar url={holder.avatarUrl} name={holder.name} size="h-8 w-8" />
      <span className="text-body-sm">
        <span className="block text-muted">{role} decides</span>
        <span className="block font-medium text-foreground underline-offset-4 group-hover:underline">
          {holder.name}
        </span>
      </span>
    </Link>
  );
}

function pastText({ toward, settledAs }: PastQuestionView): string {
  if (settledAs) return `Made permanent as ${settledAs}`;
  return toward ? `Leaned toward ${toward}` : "Stayed near the center";
}

/** How this question is going, and how each earlier one ended. */
function Story({ view, countryName }: { view: NationalQuestionView; countryName: string }) {
  const { next, past } = view;
  if (!next && past.length === 0) return null;
  return (
    <div className="mt-4 border-t border-card-border pt-4">
      {next && (
        <>
          <h4 className="text-body font-semibold text-foreground">
            The next question comes in {next.year}
          </h4>
          <p className="mt-1 text-body-sm text-muted">
            It depends on how {countryName} does on this one. So far it is{" "}
            <span className={`font-medium ${VERDICT[next.verdict].text}`}>
              {VERDICT[next.verdict].going}
            </span>
            , with average approval of {formatScore(next.approval, 0)}%. An average of{" "}
            {GOOD_APPROVAL}% ends well. Below {BAD_APPROVAL}%, or a government brought down by the
            crisis, ends badly.
          </p>
        </>
      )}
      {past.length > 0 && (
        <>
          <h4 className={`text-body font-semibold text-foreground ${next ? "mt-4" : ""}`}>
            Earlier questions
          </h4>
          <ol className="mt-2 space-y-2">
            {past.map((item) => (
              <li
                key={item.id}
                className={`flex flex-wrap items-baseline justify-between gap-x-4 border-l-4 pl-3 ${item.side ? TINT[item.side].edge : "border-card-border"}`}
              >
                <div>
                  <p className="text-body font-medium text-foreground">{item.title}</p>
                  <p className="text-body-sm text-muted">
                    {item.years}. {pastText(item)}.
                  </p>
                </div>
                <p className={`text-body-sm font-medium ${VERDICT[item.verdict].text}`}>
                  {VERDICT[item.verdict].ended}
                </p>
              </li>
            ))}
          </ol>
        </>
      )}
    </div>
  );
}

const FALLS: Partial<Record<NationalQuestionView["governmentType"], string>> = {
  presidential: "the President loses the country's trust",
  onePartyState: "the leader loses the party's trust",
};

/** The dilemma dividing the country: who is pulling it, and what the leader must decide. */
export function NationalQuestionPanel({
  countryId,
  countryName,
  view,
}: {
  countryId: CountryId;
  countryName: string;
  view: NationalQuestionView;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function decide(body: object) {
    setBusy(true);
    setError(null);
    try {
      await fetchJson(`/api/country/${countryId.toLowerCase()}/national-question`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        feature: "national-question-decision",
      });
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "That did not go through. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const { event, crisis } = view;
  const pulled = view.movers.reduce(
    (sum, mover) => sum + (mover.side === "left" ? -mover.pull : mover.pull),
    0
  );
  const settling = crisis ? 0 : view.pull - pulled;
  return (
    <Card title={`What divides ${countryName}`}>
      <div
        className="-mx-4 -mt-4 border-b border-card-border px-4 pb-4 pt-5 sm:-mx-5 sm:-mt-5 sm:px-5"
        style={{ backgroundImage: wash(view.side) }}
      >
        <h3 className="text-body-lg font-semibold text-foreground">{view.prompt}</h3>
        <p className="mt-1 text-body-sm text-muted">
          Laws and ministers pull the country one way or the other. If it stays in a shaded end, a
          national crisis follows.
        </p>
        <div className="mt-5 flex justify-between gap-6">
          {SIDES.map((side) => (
            <div key={side} className={side === "right" ? "text-right" : ""}>
              <p className={`text-body-lg font-semibold ${TINT[side].text}`}>{view[side].name}</p>
              <p className="text-body-sm text-muted">{inWords(view[side].effects)}</p>
            </div>
          ))}
        </div>
        <div className="my-5">
          <BalanceBar view={view} countryId={countryId} />
        </div>
        <p className="text-body text-muted">
          <span className="font-semibold text-foreground">{stageText(view)}.</span>{" "}
          {crisis ? `${formatTurns(crisis.turnsLeft)} left to answer.` : forecast(view)}
        </p>
      </div>

      {(crisis || event) && (
        <div className="mt-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1 basis-64">
              <h4 className="text-body font-semibold text-foreground">
                {crisis ? "The country has reached a crisis" : event?.title}
              </h4>
              <p className="text-body-sm text-muted">
                {crisis
                  ? `Make it permanent, or step back. With no answer, ${FALLS[view.governmentType] ?? "the government falls"}.`
                  : `${event?.description} ${formatTurns(event?.turnsLeft ?? 0)} left to choose.`}
              </p>
            </div>
            <Decider view={view} />
          </div>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            {crisis ? (
              <>
                <Choice
                  side={crisis.side}
                  label={`Make it permanent: ${crisis.trait}`}
                  note={
                    crisis.canSettle
                      ? crisis.traitDescription
                      : `Needs ${crisis.approvalNeeded}% approval`
                  }
                  disabled={busy || !crisis.canSettle}
                  onChoose={
                    view.canDecide ? () => decide({ kind: "crisis", answer: "settled" }) : null
                  }
                />
                <Choice
                  label="Step back"
                  note="Return to the center. Voters object"
                  disabled={busy}
                  onChoose={
                    view.canDecide ? () => decide({ kind: "crisis", answer: "stepped_back" }) : null
                  }
                />
              </>
            ) : (
              event &&
              SIDES.map((side) => (
                <Choice
                  key={side}
                  side={side}
                  label={event[side].label}
                  note={inWords(event[side].effects)}
                  disabled={busy}
                  onChoose={
                    view.canDecide ? () => decide({ kind: "event", eventId: event.id, side }) : null
                  }
                />
              ))
            )}
          </div>
          {error && (
            <p role="alert" className="mt-3 text-body-sm text-error">
              {error}
            </p>
          )}
        </div>
      )}

      <div className={crisis || event ? "mt-4 border-t border-card-border pt-4" : "mt-4"}>
        <h4 className="text-body font-semibold text-foreground">Who is pulling</h4>
        <div className="mt-2 grid gap-x-8 gap-y-3 sm:grid-cols-2">
          {SIDES.map((side) => {
            const movers = view.movers.filter((mover) => mover.side === side);
            return (
              <div key={side}>
                <p className={`mb-1 text-body font-medium ${TINT[side].text}`}>
                  Toward {view[side].toward}
                </p>
                {movers.length > 0 ? (
                  movers.map((mover) => (
                    <Mover key={mover.key} mover={mover} countryId={countryId} />
                  ))
                ) : (
                  <p className="py-1.5 text-body text-muted">Nobody yet</p>
                )}
              </div>
            );
          })}
        </div>
        {view.idle.length > 0 && (
          <p className="mt-2 text-body-sm text-muted">
            Not pulling now, but could: {view.idle.join(", ")}.
          </p>
        )}
      </div>

      {view.traits.length > 0 && (
        <div className="mt-4 border-t border-card-border pt-4">
          <h4 className="text-body font-semibold text-foreground">Also affecting {countryName}</h4>
          <dl className="mt-2 grid gap-x-8 gap-y-3 sm:grid-cols-2">
            {view.traits.map((trait) => (
              <div key={trait.id}>
                <dt className="text-body font-medium text-foreground">{trait.name}</dt>
                <dd className="text-body-sm text-muted">
                  {trait.description} {inWords(trait.effects)}. {trait.ending}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      )}

      <Story view={view} countryName={countryName} />

      <details className="mt-4 border-t border-card-border pt-3 text-body-sm text-muted">
        <summary className="cursor-pointer font-medium">Exact figures</summary>
        <dl className="mt-3 grid gap-x-8 gap-y-1.5 md:grid-cols-2">
          <Figure label="Position, from -100 to 100" value={formatScore(view.position, 0)} />
          <Figure label="Moving each turn" value={signed(view.pull)} />
          {view.movers.map((mover) => (
            <Figure
              key={mover.key}
              label={mover.title ?? mover.role}
              value={`${formatScore(mover.pull)} a turn toward ${view[mover.side].toward}`}
            />
          ))}
          {Math.abs(settling) >= 0.05 && (
            <Figure label="Slipping back to the center" value={signed(settling)} />
          )}
          {view.traits.map((trait) => (
            <Figure key={trait.id} label={trait.name} value={figures(trait.effects)} />
          ))}
          {event &&
            SIDES.map((side) => (
              <Figure key={side} label={event[side].label} value={figures(event[side].effects)} />
            ))}
          <Figure label="In effect now, traits included" value={figures(view.standing)} />
        </dl>
      </details>
    </Card>
  );
}

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-4">
      <dt>{label}</dt>
      <dd className="text-right font-medium tabular-nums text-foreground">{value}</dd>
    </div>
  );
}
