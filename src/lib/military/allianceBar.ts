/**
 * The alliance bar on war: two members of the same bloc cannot fight each other.
 *
 * NATO and the Warsaw Pact are mutual-defence treaties. A declaration by one member
 * against another is not a war the alliance survives, and the game had no gate against
 * it at all — `validateDeclareWar` checked the target, the goal, the cooldown and the
 * truce, and never once compared the two countries' membership.
 *
 * Resolved HERE, once, so the proposal gate, the enactment re-check and the panel that
 * greys the picker all read the same fact. `src/lib/military/bloc.ts` is explicit that
 * nothing in the military system may look a bloc up globally; this is the DB boundary
 * that loads it, exactly as `loadMilitaryBlocs` is for the pure combat functions.
 */
import {
  LADDER_PROJECTION,
  readIntegrationLadder,
} from "@/lib/internationalOrganizations/europeanIntegration/ladderService";
import { europeanPartners } from "@/lib/internationalOrganizations/europeanIntegration/rules/memberTerms";
import type { IntegrationLadder } from "@/lib/internationalOrganizations/europeanIntegration/rules/integrationLadder";
import type { Db } from "mongodb";
import { getGameStateCollection } from "@/lib/db/collections";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
import { allianceNameFor } from "@/lib/world/blocMembership";
import { loadMilitaryBlocRollForPreset } from "./blocLookup";
import { isCustomAlignmentPoleId } from "@/lib/constants/alignmentEras";
import { blocOf, sharesBloc, type Bloc, type BlocLookup } from "./bloc";

export interface AllianceRoll {
  /** entityId → bloc, from the live roll for the running era. */
  blocs: BlocLookup;
  /** The seed preset the roll was read for, which names the alliance. */
  preset: string;
  namesByBloc?: Record<string, string>;
  /** European treaties in force, whose members may be outside any bloc. */
  europeanTreaties?: IntegrationLadder | null;
}

const EUROPEAN_ALLIANCE_NAME = "European treaties";

/** The alliance or treaty that stops these two fighting, or null when nothing does. */
export function allianceBetween(roll: AllianceRoll, source: string, target: string): string | null {
  if (sharesBloc(roll.blocs, source, target))
    return nameForBloc(roll, blocOf(roll.blocs, source)) ?? "same alliance bloc";
  return roll.europeanTreaties && europeanPartners(roll.europeanTreaties, source).includes(target)
    ? EUROPEAN_ALLIANCE_NAME
    : null;
}

function nameForBloc(roll: AllianceRoll, bloc: Bloc): string | null {
  return (
    roll.namesByBloc?.[bloc] ??
    (isCustomAlignmentPoleId(bloc) ? null : allianceNameFor(roll.preset, bloc))
  );
}

/**
 * The era's bloc roll plus the preset that names its alliances.
 *
 * Read the same treaty roll as combat, preserving the preset and custom Bloc
 * names so a refusal can name the actual alliance.
 */
export async function loadAllianceRoll(db: Db): Promise<AllianceRoll> {
  const col = await getGameStateCollection(db);
  const gs = await col.findOne({ _id: "current" }, { projection: LADDER_PROJECTION });
  const preset = gs?.preset ?? DEFAULT_SEED_PRESET;
  return {
    ...(await loadMilitaryBlocRollForPreset(db, preset)),
    preset,
    europeanTreaties: readIntegrationLadder(gs),
  };
}

/**
 * Every country `source` is allied with, and the alliance that binds them.
 *
 * `alliance` is null when `source` is non-aligned, and `mates` is then empty: the
 * absence of a treaty binds nobody. See `sharesBloc` for why non-alignment is never
 * treated as a bloc of its own.
 */
export function alliesOf(
  roll: AllianceRoll,
  source: string
): { alliance: string | null; mates: string[] } {
  const bloc = blocOf(roll.blocs, source);
  const partners = roll.europeanTreaties ? europeanPartners(roll.europeanTreaties, source) : [];
  const treaty = partners.length > 0 ? EUROPEAN_ALLIANCE_NAME : null;
  if (bloc === "nonAligned") return { alliance: treaty, mates: partners };
  const mates = Object.keys(roll.blocs).filter(
    (c) => c !== source && sharesBloc(roll.blocs, source, c)
  );
  const names = [nameForBloc(roll, bloc), treaty].filter((name) => name !== null);
  return {
    alliance: names.length > 0 ? names.join(" and ") : null,
    mates: [...new Set([...mates, ...partners])],
  };
}

/**
 * The alliance binding these two, or null when nothing does.
 *
 * A non-null return is a refusal: the two sit in the same bloc. The string is the
 * alliance's display name where the era has one, falling back to a generic phrase
 * rather than to no refusal at all — the bar is the shared bloc, and it holds whether
 * or not the organisation carries a readable name in this world.
 */
export async function allianceBarBetween(
  db: Db,
  source: string,
  target: string
): Promise<string | null> {
  return allianceBetween(await loadAllianceRoll(db), source, target);
}
