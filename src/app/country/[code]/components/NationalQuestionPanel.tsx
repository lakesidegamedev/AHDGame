"use client";

import { useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Avatar } from "@/components/Avatar";
import { CountryFlag } from "@/components/CountryFlag";
import { Medal } from "@/components/nationalQuestion/Medal";
import type { CountryId } from "@/lib/constants/countriesCore";
import type { HolderView, MoverView, NationalQuestionView } from "@/lib/nationalQuestion/view";
import type { NationalEffects } from "@/lib/nationalQuestion/rules/chapters";
import type { QuestionSide } from "@/lib/nationalQuestion/rules/ladder";
import { fetchJson } from "@/lib/observability/fetchJson";
import { formatScore, formatTurns } from "@/lib/ui/numbers";

const LINE = "border-[#8a7340]/40";
const METAL = "border-2 border-[#97803f] shadow-md";

const TINT: Record<
  QuestionSide,
  { text: string; bar: string; glow: string; panel: string; edge: string }
> = {
  left: {
    text: "text-[#7db9f5]",
    bar: "from-[#6bb0f5] to-[#1c4f8c]",
    glow: "shadow-[0_0_18px_rgba(70,140,230,0.85)]",
    panel: "from-info/15 md:border-t-info border-l-info",
    edge: "border-[#3f86d6]",
  },
  right: {
    text: "text-[#ecc75e]",
    bar: "from-[#f2c95c] to-[#8a6417]",
    glow: "shadow-[0_0_18px_rgba(214,168,60,0.85)]",
    panel: "from-gold/15 md:border-t-gold border-l-gold",
    edge: "border-[#c79a35]",
  },
};

const STAGE = {
  balanced: "",
  leaning: "Leaning toward",
  committed: "Set on",
  extreme: "All in on",
};

const scene = (side: QuestionSide, view: NationalQuestionView) =>
  `/static/national-question/${view[side].scene}-${side}.webp`;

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

function Portrait({ holder, size = "h-14 w-14" }: { holder: HolderView; size?: string }) {
  return (
    <span className={`shrink-0 overflow-hidden rounded-lg ${METAL}`}>
      <Avatar url={holder.avatarUrl} name={holder.name} size={size} className="rounded-none" />
    </span>
  );
}

function Mover({ mover, countryId }: { mover: MoverView; countryId: CountryId }) {
  return (
    <Link
      href={mover.href}
      className="group flex items-center gap-3.5 rounded-lg py-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
    >
      {mover.holder ? (
        <Portrait holder={mover.holder} />
      ) : (
        <span
          className={`flex h-[60px] w-[60px] shrink-0 items-center justify-center rounded-lg bg-card-elevated ${METAL}`}
        >
          <CountryFlag country={countryId} size="xl" />
        </span>
      )}
      <span className="min-w-0">
        <span className="block text-body-sm text-muted">{mover.role}</span>
        <span className="block text-body-lg font-semibold text-foreground underline-offset-4 group-hover:underline">
          {mover.holder?.name ?? mover.title}
        </span>
        <span className="block text-body text-muted">{mover.text}</span>
      </span>
    </Link>
  );
}

/** Seven lamps: a crisis at each end, two stages a side, and the balanced center. */
const LAMPS = [-90, -65, -35, 0, 35, 65, 90];

function lampLit(lamp: number, position: number): boolean {
  const distance = Math.abs(position);
  if (distance < 20) return lamp === 0;
  if (lamp === 0 || lamp < 0 !== position < 0) return false;
  const stage = distance < 50 ? 35 : distance < 80 ? 65 : 90;
  return Math.abs(lamp) === stage;
}

function BalanceBar({ view }: { view: NationalQuestionView }) {
  const needle = 50 + view.position / 2;
  const tint = TINT[view.side ?? "left"];
  return (
    <div
      role="meter"
      aria-label={view.title}
      aria-valuemin={-100}
      aria-valuemax={100}
      aria-valuenow={Math.round(view.position)}
      aria-valuetext={stageText(view)}
      className="relative -mx-2 h-5 rounded border-2 border-[#8a7340] bg-gradient-to-b from-[#08080c] to-[#1b1b25] shadow-lg md:-mx-5 md:h-[26px]"
    >
      <span className="absolute inset-y-0 left-0 w-[10%] bg-gradient-to-b from-[#8f2c31] to-[#481316]" />
      <span className="absolute inset-y-0 right-0 w-[10%] bg-gradient-to-b from-[#8f2c31] to-[#481316]" />
      <span
        className={`absolute inset-y-0 bg-gradient-to-b transition-all duration-1000 ${tint.bar} ${tint.glow}`}
        style={{ left: `${Math.min(50, needle)}%`, width: `${Math.abs(needle - 50)}%` }}
      >
        <span className="absolute inset-0 bg-[repeating-linear-gradient(60deg,rgba(255,255,255,0.16)_0_6px,transparent_6px_13px)]" />
      </span>
      {[10, 25, 40, 60, 75, 90].map((notch) => (
        <span
          key={notch}
          className="absolute inset-y-0 -ml-px w-0.5 bg-[#8a7340]"
          style={{ left: `${notch}%` }}
        />
      ))}
      {LAMPS.map((lamp) => {
        const lit = lampLit(lamp, view.position);
        const off =
          Math.abs(lamp) === 90 ? "from-[#a04a4e] to-[#3c1013]" : "from-[#6b6b76] to-[#25252e]";
        return (
          <span
            key={lamp}
            className={`absolute -top-[22px] -ml-[5px] h-2.5 w-2.5 rounded-full border border-[#8a7340] bg-gradient-to-br md:-top-7 md:-ml-[7px] md:h-3.5 md:w-3.5 ${
              lit ? `${tint.bar} ${tint.glow}` : off
            }`}
            style={{ left: `${50 + lamp / 2}%` }}
          />
        );
      })}
      <span
        className={`absolute -inset-y-2 -ml-1 w-2 rounded-sm bg-gradient-to-r from-[#b8a878] via-[#fffbe9] to-[#8f7f52] transition-[left] duration-1000 ${tint.glow}`}
        style={{ left: `${needle}%` }}
      />
    </div>
  );
}

function stageText(view: NationalQuestionView): string {
  if (view.crisis) return `Crisis over ${view[view.crisis.side].toward}`;
  if (!view.side || view.zone === "balanced") return "Evenly balanced";
  return `${STAGE[view.zone]} ${view[view.side].toward}`;
}

function IllustratedChoice({
  view,
  side,
  label,
  note,
  disabled,
  onChoose,
}: {
  view: NationalQuestionView;
  side: QuestionSide;
  label: string;
  note: string;
  disabled: boolean;
  onChoose: (() => void) | null;
}) {
  const body = (
    <>
      <Image
        src={scene(side, view)}
        alt=""
        fill
        sizes="(max-width: 768px) 100vw, 600px"
        className="object-cover object-[50%_70%] transition-transform duration-500 group-hover:scale-105"
      />
      <span className="absolute inset-0 bg-gradient-to-r from-[#08080e]/95 from-25% via-[#08080e]/60 via-55% to-transparent" />
      <span className="absolute inset-0 flex flex-col justify-center px-4.5 text-left">
        <span className="text-[18px] font-semibold leading-6 text-white">{label}</span>
        <span className="max-w-[60%] text-body text-[#d2d2dc]">{note}</span>
      </span>
    </>
  );
  const frame = `group relative block h-24 w-full overflow-hidden rounded-lg border-2 shadow-lg md:h-[120px] ${TINT[side].edge}`;
  return onChoose ? (
    <button
      type="button"
      onClick={onChoose}
      disabled={disabled}
      className={`${frame} focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:opacity-60`}
    >
      {body}
    </button>
  ) : (
    <div className={frame}>{body}</div>
  );
}

function Decider({ view }: { view: NationalQuestionView }) {
  const { role, holder } = view.decider;
  if (!holder) return <p className="text-body text-muted">{role}: vacant</p>;
  return (
    <Link href={holder.href} className="group flex shrink-0 items-center gap-3">
      <Portrait holder={holder} size="h-10 w-10" />
      <span>
        <span className="block text-body-sm text-muted">{role} decides</span>
        <span className="block text-body font-semibold text-foreground underline-offset-4 group-hover:underline">
          {holder.name}
        </span>
      </span>
    </Link>
  );
}

const FALLS: Partial<Record<NationalQuestionView["governmentType"], string>> = {
  presidential: "the President loses the country's trust",
  onePartyState: "the leader loses the party's trust",
};

/** The dilemma dividing the country: who is pulling it, and what the leader must decide. */
export function NationalQuestionPanel({
  countryId,
  view,
}: {
  countryId: CountryId;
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
  const sides = ["left", "right"] as const;
  const pulled = view.movers.reduce(
    (sum, mover) => sum + (mover.side === "left" ? -mover.pull : mover.pull),
    0
  );
  const settling = crisis ? 0 : view.pull - pulled;
  const dimmed = (side: QuestionSide) => view.zone !== "balanced" && view.side !== side;

  return (
    <section
      aria-label={view.title}
      className={`overflow-hidden rounded-xl border bg-card shadow-card ${LINE}`}
    >
      <div className="relative h-[250px] bg-[#14141c] md:h-[330px]">
        {sides.map((side) => (
          <div
            key={side}
            className={`absolute inset-y-0 w-[52%] transition-[filter] duration-1000 ${
              side === "left"
                ? "left-0 [clip-path:polygon(0_0,100%_0,92.3%_100%,0_100%)]"
                : "right-0 [clip-path:polygon(7.7%_0,100%_0,100%_100%,0_100%)]"
            } ${dimmed(side) ? "brightness-[0.6] saturate-[0.45]" : ""}`}
          >
            <Image
              src={scene(side, view)}
              alt=""
              fill
              sizes="(max-width: 768px) 60vw, 660px"
              className="object-cover"
            />
          </div>
        ))}
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_50%_62%_at_50%_26%,rgba(10,10,16,0.8),rgba(10,10,16,0.15)_75%,transparent)]" />
        <div className="absolute inset-0 bg-gradient-to-b from-transparent from-45% via-[#1d1d2a]/70 via-75% to-[#1d1d2a]" />
        <div className="absolute inset-x-0 top-6 px-6 text-center md:top-11 md:px-40">
          <h2 className="text-[26px] font-bold leading-tight tracking-tight text-white [text-shadow:0_2px_10px_#000] md:text-[36px]">
            {view.title}
          </h2>
          <p className="mx-auto mt-2 max-w-[560px] text-body text-[#d9d9e2] [text-shadow:0_2px_8px_#000]">
            {view.prompt}
          </p>
        </div>
      </div>

      <div className="bg-[#1d1d2a]">
        <div className="relative -mt-[92px] grid grid-cols-[92px_1fr_92px] items-center px-3.5 pb-5 md:-mt-[140px] md:grid-cols-[148px_1fr_148px] md:px-8">
          <Medal
            symbol={view.left.symbol}
            tone="left"
            dimmed={dimmed("left")}
            className="relative z-10"
          />
          <BalanceBar view={view} />
          <Medal
            symbol={view.right.symbol}
            tone="right"
            dimmed={dimmed("right")}
            className="relative z-10"
          />
        </div>
        <div className="grid grid-cols-2 gap-x-6 gap-y-4 px-4 pb-6 text-center md:grid-cols-[200px_1fr_200px] md:px-2">
          <p
            className={`max-md:justify-self-start max-md:max-w-28 text-body font-semibold md:text-[18px] ${TINT.left.text}`}
          >
            {view.left.name}
          </p>
          <div className="max-md:order-last max-md:col-span-2">
            <p className="text-[18px] font-semibold leading-7 text-white md:text-[20px]">
              {stageText(view)}
            </p>
            <p className="text-body text-[#a9a9b6]">
              {crisis ? `${formatTurns(crisis.turnsLeft)} left to answer.` : forecast(view)}
            </p>
          </div>
          <p
            className={`max-md:justify-self-end max-md:max-w-28 text-body font-semibold md:text-[18px] ${TINT.right.text}`}
          >
            {view.right.name}
          </p>
        </div>
      </div>

      <div className={`grid border-t md:grid-cols-2 ${LINE}`}>
        {sides.map((side) => {
          const movers = view.movers.filter((mover) => mover.side === side);
          return (
            <div
              key={side}
              className={`border-l-[3px] bg-gradient-to-r to-transparent to-80% px-5 py-3 md:border-l-0 md:border-t-[3px] md:bg-gradient-to-b md:px-8 ${TINT[side].panel}`}
            >
              {movers.length > 0 ? (
                movers.map((mover) => <Mover key={mover.key} mover={mover} countryId={countryId} />)
              ) : (
                <p className="py-3 text-body text-muted">
                  No law or minister is pulling toward {view[side].toward}.
                </p>
              )}
            </div>
          );
        })}
      </div>

      {(crisis || event) && (
        <div className={`border-t bg-card-elevated/40 px-5 py-5 md:px-8 ${LINE}`}>
          <div className="mb-4 flex flex-col justify-between gap-4 md:flex-row md:items-center">
            <div>
              <h3 className="text-heading font-semibold tracking-tight text-foreground">
                {crisis ? "The country has reached a crisis" : event?.title}
              </h3>
              <p className="text-body text-muted">
                {crisis
                  ? `Make it permanent, or step back. With no answer, ${FALLS[view.governmentType] ?? "the government falls"}.`
                  : `${event?.description} ${formatTurns(event?.turnsLeft ?? 0)} left to choose.`}
              </p>
            </div>
            <Decider view={view} />
          </div>
          {crisis ? (
            <div className="grid gap-3 md:grid-cols-2 md:gap-5">
              <IllustratedChoice
                view={view}
                side={crisis.side}
                label={crisis.trait}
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
              <IllustratedChoice
                view={view}
                side={crisis.side === "left" ? "right" : "left"}
                label="Step back"
                note="Return to the center. Voters object"
                disabled={busy}
                onChoose={
                  view.canDecide ? () => decide({ kind: "crisis", answer: "stepped_back" }) : null
                }
              />
            </div>
          ) : (
            event && (
              <div className="grid gap-3 md:grid-cols-2 md:gap-5">
                {sides.map((side) => (
                  <IllustratedChoice
                    key={side}
                    view={view}
                    side={side}
                    label={event[side].label}
                    note={inWords(event[side].effects)}
                    disabled={busy}
                    onChoose={
                      view.canDecide
                        ? () => decide({ kind: "event", eventId: event.id, side })
                        : null
                    }
                  />
                ))}
              </div>
            )
          )}
          {error && (
            <p role="alert" className="mt-3 text-body text-error">
              {error}
            </p>
          )}
        </div>
      )}

      {view.traits.length > 0 && (
        <ul className={`grid gap-5 border-t px-5 py-5 md:grid-cols-2 md:gap-8 md:px-8 ${LINE}`}>
          {view.traits.map((trait) => (
            <li key={trait.id} className="flex items-center gap-4">
              <Medal
                symbol={trait.symbol}
                tone={trait.helps ? "helps" : "hurts"}
                className="w-[72px] shrink-0 md:w-[84px]"
              />
              <div className="min-w-0">
                <p className="text-body-lg font-semibold text-foreground">{trait.name}</p>
                <p className="text-body text-muted">
                  {trait.description} {trait.ending}
                </p>
              </div>
            </li>
          ))}
        </ul>
      )}

      <details className={`border-t px-5 py-3 text-body-sm text-muted md:px-8 ${LINE}`}>
        <summary className="cursor-pointer font-medium text-foreground">Exact figures</summary>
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
            sides.map((side) => (
              <Figure key={side} label={event[side].label} value={figures(event[side].effects)} />
            ))}
          <Figure label="In effect now, traits included" value={figures(view.standing)} />
        </dl>
      </details>
    </section>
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
