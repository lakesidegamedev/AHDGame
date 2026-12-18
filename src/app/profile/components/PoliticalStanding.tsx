import Link from "next/link";
import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import type { Character } from "@/lib/db/types/character";
import type { State } from "@/lib/db/types/state";
import { SectionHeader } from "./ProfileMeters";
import { PROFILE_LINK_CLASS } from "./profileStyles";
import { InfoTooltip } from "@/components/InfoTooltip";
import { ACTION_HOARDING_PENALTY } from "@/lib/actions/recommendationsConstants";
import { energyActionLimits } from "@/lib/stats/statDrift";
import { STAT_MIN } from "@/lib/stats/statsConstants";
import { favorabilityDecay } from "@/lib/government/rules/accountability";

interface PoliticalStandingProps {
  character: Character;
  homeState: State | null;
  influence: number;
  nationalInfluence: number;
  influenceDecay: string;
  nationalGainPerTurn: string;
  favorability: number;
  infamy: number;
  infamyPenalty: string | null;
  maxNPI: number;
  /** Ordinal rank on the country's national influence board; 0 or absent when unknown. */
  nationalRank?: number;
  baseActionsPerTurn?: number;
  officeActionBonus?: number;
  chairActionBonus?: number;
  /** Labeled per-source breakdown lines (Base / Office / Cabinet / Chair / Party). */
  actionBreakdown?: { label: string; amount: number }[];
  totalActionsPerTurn: number;
  actionHoarding: boolean;
  /** Party influence bonus actions this turn (0-max) */
  bonusActionsFromParty?: number;
  /** Party influence max bonus cap from config */
  partyInfluenceMaxBonus?: number;
  /** Net party influence gain/loss per turn */
  partyInfluenceNetGain?: number;
  /** Per-turn sources behind the party influence change, from the turn formula inputs. */
  partyInfluenceBreakdown?: {
    fromAlignment: number;
    fromLeadership: number;
    infamyPenalty: number;
    decay: number;
  };
  /** Per-turn sources behind the national influence change. */
  nationalBreakdown?: { fromStateInfluence: number; fromPosition: number; decay: number };
  /** Character's share of total party influence (0-100%) */
  partyInfluenceShare?: number;
  /** Whether this is the viewer's own profile; controls Campaign Office link visibility */
  isOwnProfile?: boolean;
}

type Tone = "neutral" | "gain" | "loss";

interface StandingRow {
  key: string;
  label: string;
  tooltip: ReactNode;
  value: string;
  perTurn: string | null;
  perTurnTone: Tone;
  note: ReactNode;
  noteTone: Tone;
}

const TONE_CLASS: Record<Tone, string> = {
  neutral: "text-muted",
  gain: "text-success",
  loss: "text-error",
};

const MINUS = "−";

/** Rows whose per-turn change can be tapped to see where the gain comes from. */
const GAIN_TOOLTIP_ROWS = new Set(["actions", "national", "party"]);

/** Signed per-turn change, coloured by direction; zero reads as neutral. */
function signedChange(value: number, digits: number): { text: string; tone: Tone } {
  const magnitude = Math.abs(value).toFixed(digits);
  if (Number(magnitude) === 0) return { text: magnitude, tone: "neutral" };
  return value > 0
    ? { text: `+${magnitude}`, tone: "gain" }
    : { text: `${MINUS}${magnitude}`, tone: "loss" };
}

function BreakdownLine({
  label,
  amount,
  digits,
}: {
  label: string;
  amount: number;
  digits: number;
}) {
  const change = signedChange(amount, digits);
  return (
    <div className="flex justify-between gap-3 tabular-nums">
      <span>{label}</span>
      <span className={TONE_CLASS[change.tone]}>{change.text}</span>
    </div>
  );
}

/** Per-source action breakdown shown in the Actions tooltip. */
function ActionsTooltipBody({
  baseActionsPerTurn,
  officeActionBonus,
  chairActionBonus,
  bonusActionsFromParty,
  actionsPerTurn,
  totalActionsPerTurn,
  actionBreakdown,
  actionCap,
  hoardThreshold,
}: {
  baseActionsPerTurn?: number;
  officeActionBonus?: number;
  chairActionBonus?: number;
  bonusActionsFromParty?: number;
  actionsPerTurn: number;
  totalActionsPerTurn: number;
  actionBreakdown?: { label: string; amount: number }[];
  actionCap: number;
  hoardThreshold: number;
}) {
  const t = useTranslations("profile.standing");
  return (
    <>
      <p>
        {baseActionsPerTurn != null && officeActionBonus != null ? (
          <>
            {t("actionsBase", { count: baseActionsPerTurn })}
            {officeActionBonus > 0 && <> + {t("actionsOffice", { count: officeActionBonus })}</>}
            {(chairActionBonus ?? 0) > 0 && (
              <> + {t("actionsChair", { count: chairActionBonus ?? 0 })}</>
            )}
            {(bonusActionsFromParty ?? 0) > 0 && (
              <> + {t("actionsParty", { count: bonusActionsFromParty ?? 0 })}</>
            )}{" "}
            = <strong>{actionsPerTurn}</strong> {t("actionsPerTurnUnit")}
          </>
        ) : (
          <>{t("actionsSimple", { count: totalActionsPerTurn })}</>
        )}
      </p>
      {actionBreakdown && actionBreakdown.length > 0 && (
        <div className="space-y-0.5 border-t border-card-border/30 pt-1">
          {actionBreakdown.map((item) => (
            <div key={item.label} className="flex justify-between gap-3 tabular-nums">
              <span>{item.label}</span>
              <span>+{item.amount}</span>
            </div>
          ))}
        </div>
      )}
      <p>{t("turnExplainer", { cap: actionCap })}</p>
      <p>
        {t("hoardWarning", {
          threshold: hoardThreshold,
          penalty: ACTION_HOARDING_PENALTY,
        })}
      </p>
    </>
  );
}

/**
 * Political standing as a table: one row per measure with its value, its
 * change per turn and what it means. Colour appears only on gains, losses
 * and penalties; everything else is neutral.
 */
export function PoliticalStanding({
  character,
  homeState,
  influence,
  nationalInfluence,
  influenceDecay,
  nationalGainPerTurn,
  favorability,
  infamy,
  infamyPenalty,
  maxNPI,
  nationalRank = 0,
  baseActionsPerTurn,
  officeActionBonus,
  chairActionBonus,
  actionBreakdown,
  totalActionsPerTurn,
  actionHoarding,
  bonusActionsFromParty,
  partyInfluenceMaxBonus,
  partyInfluenceNetGain,
  partyInfluenceBreakdown,
  nationalBreakdown,
  partyInfluenceShare,
  isOwnProfile = true,
}: PoliticalStandingProps) {
  const t = useTranslations("profile.standing");
  // Action cap and hoard threshold scale with the character's Energy stat
  // (engine: actionRefresh.ts -> energyActionLimits). Unmigrated characters with
  // no Energy stat fall back to the baseline via STAT_MIN, matching the engine.
  const { cap: actionCap, threshold: hoardThreshold } = energyActionLimits(
    character.stats?.energy ?? STAT_MIN
  );
  const actionsPerTurn = totalActionsPerTurn + (bonusActionsFromParty ?? 0);
  const showParty = character.party && character.party !== "independent";

  const actionsChange = signedChange(actionsPerTurn, 0);
  const influenceChange = signedChange(-Number(influenceDecay), 2);
  const nationalChange = signedChange(Number(nationalGainPerTurn), 2);
  const favDecay = favorabilityDecay(favorability, infamy, character.governmentFavorabilityDrain);
  const favorabilityChange = favDecay.total > 0 ? signedChange(-favDecay.total, 3) : null;
  const partyChange = partyInfluenceNetGain != null ? signedChange(partyInfluenceNetGain, 1) : null;
  const nationalTop = maxNPI.toFixed(1);

  const rows: StandingRow[] = [
    {
      key: "actions",
      label: t("actions"),
      tooltip: (
        <ActionsTooltipBody
          baseActionsPerTurn={baseActionsPerTurn}
          officeActionBonus={officeActionBonus}
          chairActionBonus={chairActionBonus}
          bonusActionsFromParty={bonusActionsFromParty}
          actionsPerTurn={actionsPerTurn}
          totalActionsPerTurn={totalActionsPerTurn}
          actionBreakdown={actionBreakdown}
          actionCap={actionCap}
          hoardThreshold={hoardThreshold}
        />
      ),
      value: `${character.actions} / ${actionCap}`,
      perTurn: actionsChange.text,
      perTurnTone: actionsChange.tone,
      note: actionHoarding
        ? t("hoarding", { penalty: ACTION_HOARDING_PENALTY })
        : t("hoardAbove", { threshold: hoardThreshold }),
      noteTone: actionHoarding ? "loss" : "neutral",
    },
    {
      key: "influence",
      label: t("stateInfluence"),
      tooltip: <p>{t("influenceTooltip")}</p>,
      value: `${influence.toFixed(1)}%`,
      perTurn: influenceChange.text,
      perTurnTone: influenceChange.tone,
      note: homeState?.name ?? null,
      noteTone: "neutral",
    },
    {
      key: "national",
      label: t("nationalInfluence"),
      tooltip: (
        <>
          <p>{t("nationalTooltip")}</p>
          {nationalBreakdown && (
            <div className="space-y-0.5 border-t border-card-border/30 pt-1">
              <BreakdownLine
                label={t("nationalFromState")}
                amount={nationalBreakdown.fromStateInfluence}
                digits={2}
              />
              {nationalBreakdown.fromPosition > 0 && (
                <BreakdownLine
                  label={t("nationalFromPosition")}
                  amount={nationalBreakdown.fromPosition}
                  digits={2}
                />
              )}
              <BreakdownLine
                label={t("nationalDecay")}
                amount={-nationalBreakdown.decay}
                digits={2}
              />
              <BreakdownLine
                label={t("netPerTurn")}
                amount={Number(nationalGainPerTurn)}
                digits={2}
              />
            </div>
          )}
        </>
      ),
      value: nationalInfluence.toFixed(1),
      perTurn: nationalChange.text,
      perTurnTone: nationalChange.tone,
      note:
        nationalRank > 0
          ? t("nationalRankTop", { rank: nationalRank, top: nationalTop })
          : t("nationalTop", { top: nationalTop }),
      noteTone: "neutral",
    },
    {
      key: "favorability",
      label: t("favorability"),
      tooltip: (
        <>
          <p>{t("favorabilityTooltip")}</p>
          {favDecay.total > 0 && (
            <div className="space-y-0.5 border-t border-card-border/30 pt-1">
              <BreakdownLine
                label={t("favorabilityAboveThreshold")}
                amount={-favDecay.aboveThreshold}
                digits={3}
              />
              <BreakdownLine
                label={t("favorabilityFromInfamy")}
                amount={-favDecay.fromInfamy}
                digits={3}
              />
              <BreakdownLine
                label={t("favorabilityFromGovernment")}
                amount={-favDecay.fromGovernment}
                digits={3}
              />
            </div>
          )}
        </>
      ),
      value: `${favorability.toFixed(1)}%`,
      perTurn: favorabilityChange?.text ?? null,
      perTurnTone: favorabilityChange?.tone ?? "neutral",
      note: favDecay.total > 0 ? t("favorabilityCooling") : t("favorabilityStable"),
      noteTone: "neutral",
    },
    {
      key: "infamy",
      label: t("infamy"),
      tooltip: <p>{t("infamyTooltip")}</p>,
      value: `${infamy.toFixed(1)}%`,
      perTurn: null,
      perTurnTone: "neutral",
      note: infamyPenalty ? t("infamyCost", { value: infamyPenalty }) : t("infamySafe"),
      noteTone: infamyPenalty ? "loss" : "neutral",
    },
  ];

  if (showParty) {
    rows.push({
      key: "party",
      label: t("partyInfluence"),
      tooltip: (
        <>
          <p>{t("partyInfluenceTooltip")}</p>
          {partyInfluenceBreakdown && partyInfluenceNetGain != null && (
            <div className="space-y-0.5 border-t border-card-border/30 pt-1">
              <BreakdownLine
                label={t("partyFromAlignment")}
                amount={partyInfluenceBreakdown.fromAlignment}
                digits={1}
              />
              {partyInfluenceBreakdown.fromLeadership > 0 && (
                <BreakdownLine
                  label={t("partyFromLeadership")}
                  amount={partyInfluenceBreakdown.fromLeadership}
                  digits={1}
                />
              )}
              {partyInfluenceBreakdown.infamyPenalty > 0 && (
                <BreakdownLine
                  label={t("partyInfamyPenalty")}
                  amount={-partyInfluenceBreakdown.infamyPenalty}
                  digits={1}
                />
              )}
              <BreakdownLine
                label={t("partyDecay")}
                amount={-partyInfluenceBreakdown.decay}
                digits={1}
              />
              <BreakdownLine label={t("netPerTurn")} amount={partyInfluenceNetGain} digits={1} />
            </div>
          )}
          {bonusActionsFromParty != null && (
            <p>
              {t("partyBonusEarning", {
                count: bonusActionsFromParty,
                max: partyInfluenceMaxBonus ?? 6,
              })}
            </p>
          )}
          {partyInfluenceShare != null && <p>{t("partyShare", { share: partyInfluenceShare })}</p>}
        </>
      ),
      value: (character.partyInfluence ?? 0).toFixed(1),
      perTurn: partyChange?.text ?? null,
      perTurnTone: partyChange?.tone ?? "neutral",
      note:
        bonusActionsFromParty != null
          ? t("partyBonus", { count: bonusActionsFromParty, max: partyInfluenceMaxBonus ?? 6 })
          : t("withinPartyStanding"),
      noteTone: "neutral",
    });
  }

  return (
    <section>
      <SectionHeader
        action={
          isOwnProfile ? (
            <Link href="/actions" className={`text-body-sm ${PROFILE_LINK_CLASS}`}>
              {t("campaignOffice")}
            </Link>
          ) : undefined
        }
      >
        {t("title")}
      </SectionHeader>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse">
          <thead>
            <tr className="whitespace-nowrap border-b border-card-border text-body-sm text-muted">
              <th scope="col" className="pb-2 pr-3 text-left font-medium">
                {t("colMeasure")}
              </th>
              <th scope="col" className="px-3 pb-2 text-right font-medium">
                {t("colValue")}
              </th>
              <th scope="col" className="pb-2 pl-3 text-right font-medium md:pr-3">
                {t("colPerTurn")}
              </th>
              <th
                scope="col"
                className="hidden w-2/5 pb-2 pl-6 text-left font-medium md:table-cell"
              >
                {t("colNotes")}
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key} className="border-b border-card-border/60 last:border-b-0">
                <th scope="row" className="py-3 pr-3 text-left align-baseline">
                  <InfoTooltip
                    trigger={
                      <span className="text-body font-medium text-foreground underline decoration-dotted decoration-muted/60 underline-offset-4">
                        {row.label}
                      </span>
                    }
                  >
                    <div className="space-y-1 text-muted">{row.tooltip}</div>
                  </InfoTooltip>
                  {row.note && (
                    <span
                      className={`mt-0.5 block text-body-sm font-normal md:hidden ${TONE_CLASS[row.noteTone]}`}
                    >
                      {row.note}
                    </span>
                  )}
                </th>
                <td className="whitespace-nowrap px-3 py-3 text-right align-baseline text-heading font-semibold tabular-nums text-foreground">
                  {row.value}
                </td>
                <td
                  className={`whitespace-nowrap py-3 pl-3 text-right align-baseline text-body tabular-nums md:pr-3 ${TONE_CLASS[row.perTurnTone]}`}
                >
                  {row.perTurn != null && GAIN_TOOLTIP_ROWS.has(row.key) ? (
                    <InfoTooltip
                      trigger={
                        <span
                          className={`underline decoration-dotted underline-offset-4 ${TONE_CLASS[row.perTurnTone]}`}
                        >
                          {row.perTurn}
                        </span>
                      }
                    >
                      <div className="space-y-1 text-muted">{row.tooltip}</div>
                    </InfoTooltip>
                  ) : (
                    // A stat with no per-turn change shows a dash, not an empty cell.
                    (row.perTurn ?? <span className="text-muted">-</span>)
                  )}
                </td>
                <td
                  className={`hidden py-3 pl-6 align-baseline text-body-sm md:table-cell ${TONE_CLASS[row.noteTone]}`}
                >
                  {row.note}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
