/**
 * Central Bank prime rate change Discord embed builder.
 * Pure (no I/O) — call from the rate-change route after the DB write succeeds,
 * then pass the returned embed to sendCountryGameEvent.
 */
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { DISCORD_COLORS, type DiscordEmbed } from "@/lib/discordWebhooks";
import { centralBankUrl } from "@/lib/urls";
import { runtimeConfig } from "@/lib/config/runtime";

export interface PrimeRateChangeInput {
  countryId: CountryId;
  previousRate: number;
  newRate: number;
  /** Display name of the actor — already includes "(admin)" suffix when an admin overrides. */
  changedByName: string;
  reason?: string;
  /** When true, the cut exceeded the normal threshold and +10 scrutiny was applied to the chair. */
  scrutinyApplied?: boolean;
}

const BASE_URL = runtimeConfig.publicBaseUrlOrDefault();

export function buildPrimeRateChangeEmbed(input: PrimeRateChangeInput): DiscordEmbed {
  const { countryId, previousRate, newRate, changedByName, reason, scrutinyApplied } = input;

  // Caller (route) rejects equal-rate requests with HTTP 400 before this runs.
  // Treat equality as a programmer error rather than rendering an ambiguous embed.
  if (previousRate === newRate) {
    throw new Error("buildPrimeRateChangeEmbed: previousRate and newRate must differ");
  }

  const isHike = newRate > previousRate;
  const bankName = COUNTRY_CONFIGS[countryId].centralBank.name;
  const verbTitle = isHike ? "Rate Hike" : "Rate Cut";
  const verbDescription = isHike ? "raised" : "lowered";
  const color = isHike ? DISCORD_COLORS.primeRateHike : DISCORD_COLORS.primeRateCut;

  // Basis points: 1% = 100 bps. Round to nearest integer to absorb float noise.
  const bpsDelta = Math.round((newRate - previousRate) * 100);
  const signedBps = `${bpsDelta > 0 ? "+" : ""}${bpsDelta} bps`;

  const url = `${BASE_URL}${centralBankUrl(countryId)}`;

  const fields: NonNullable<DiscordEmbed["fields"]> = [
    { name: "Chair", value: changedByName, inline: true },
    { name: "Change", value: signedBps, inline: true },
    { name: "View", value: `[Open Central Bank](${url})`, inline: true },
  ];

  if (reason) {
    fields.push({ name: "Reason", value: reason });
  }

  if (scrutinyApplied) {
    fields.push({ name: "Scrutiny", value: "+10 scrutiny applied (aggressive cut)" });
  }

  return {
    title: `${bankName} — ${verbTitle}`,
    description: `Prime rate ${verbDescription} from ${previousRate.toFixed(2)}% to ${newRate.toFixed(2)}% (${signedBps}).`,
    color,
    fields,
    url,
    footer: { text: "A House Divided" },
    timestamp: new Date().toISOString(),
  };
}

export type FxRegimeLabel = "float" | "band" | "peg";

function regimeLabel(regime: FxRegimeLabel): string {
  if (regime === "peg") return "Pegged";
  if (regime === "band") return "Banded";
  return "Floating";
}

export interface FxRegimeChangeInput {
  countryId: CountryId;
  previousRegime: FxRegimeLabel;
  regime: FxRegimeLabel;
  capitalControls: boolean;
  pegTarget?: number | null;
  changedByName: string;
}

/** Announce a declared exchange-rate regime: it changes the rules for every holder. */
export function buildFxRegimeChangeEmbed(input: FxRegimeChangeInput): DiscordEmbed {
  const { countryId, previousRegime, regime, capitalControls, pegTarget, changedByName } = input;
  const bankName = COUNTRY_CONFIGS[countryId].centralBank.name;
  const url = `${BASE_URL}${centralBankUrl(countryId)}`;
  const fields: NonNullable<DiscordEmbed["fields"]> = [
    { name: "Chair", value: changedByName, inline: true },
    { name: "Was", value: regimeLabel(previousRegime), inline: true },
    { name: "Now", value: regimeLabel(regime), inline: true },
    { name: "Capital controls", value: capitalControls ? "On" : "Off", inline: true },
  ];
  if (regime === "peg" && pegTarget) {
    fields.push({ name: "Peg", value: pegTarget.toFixed(4), inline: true });
  }
  fields.push({ name: "View", value: `[Open Central Bank](${url})`, inline: true });
  return {
    title: `${bankName} — Exchange Rate Regime`,
    description: `${regimeLabel(previousRegime)} to ${regimeLabel(regime)}${capitalControls ? " with capital controls" : ""}.`,
    color: DISCORD_COLORS.fxRegime,
    fields,
    footer: { text: "A House Divided" },
  };
}

export interface InterventionPolicyChangeInput {
  countryId: CountryId;
  action: "set" | "adjust" | "cancel";
  floor?: number | null;
  ceiling?: number | null;
  maxSpendPerTurn?: number | null;
  changedByName: string;
}

/** Announce the defence band the desk will work, not the trades it makes inside it. */
export function buildInterventionPolicyChangeEmbed(
  input: InterventionPolicyChangeInput
): DiscordEmbed {
  const { countryId, action, floor, ceiling, maxSpendPerTurn, changedByName } = input;
  const bankName = COUNTRY_CONFIGS[countryId].centralBank.name;
  const url = `${BASE_URL}${centralBankUrl(countryId)}`;
  const verb = action === "cancel" ? "Cancelled" : action === "set" ? "Band Set" : "Band Adjusted";
  const fields: NonNullable<DiscordEmbed["fields"]> = [
    { name: "Chair", value: changedByName, inline: true },
  ];
  if (action !== "cancel") {
    if (floor != null) fields.push({ name: "Floor", value: floor.toFixed(4), inline: true });
    if (ceiling != null) fields.push({ name: "Ceiling", value: ceiling.toFixed(4), inline: true });
    if (maxSpendPerTurn != null) {
      fields.push({
        name: "Max spend / turn",
        value: maxSpendPerTurn.toLocaleString("en-US"),
        inline: true,
      });
    }
  }
  fields.push({ name: "View", value: `[Open Central Bank](${url})`, inline: true });
  return {
    title: `${bankName} — Intervention ${verb}`,
    description:
      action === "cancel"
        ? "The desk will no longer defend a band."
        : "The desk will defend this range. Individual trades stay unpublished.",
    color: DISCORD_COLORS.intervention,
    fields,
    footer: { text: "A House Divided" },
  };
}
