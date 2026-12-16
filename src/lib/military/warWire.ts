/**
 * A settled war's dispatch to World News.
 *
 * WHAT IS NEWS. Offers, withdrawals and rejections stay off the wire; only
 * the ending and its term post, plus a white peace (a war ending with nobody
 * paying is still world news). The other post is a country entering a war
 * under a mutual-defence pact (buildTreatyEntryDispatch): nobody there voted
 * for it, so the wire is the only notice.
 *
 * PURE BUILDERS. Each function takes a document and returns copy. DB writes
 * and stamping live in `emitWarWire`, keeping copy testable without a DB and
 * stamping testable without asserting on prose.
 *
 * COPY RULES (project-wide): no em or en dashes; no calendar years or
 * "current rate" phrasing, since text must read correctly in every era; no
 * anchor units, which are not player-facing. An indemnity figure prints
 * beside the country that paid it, in that country's money.
 */
import type { ConflictDoc } from "@/lib/db/types/conflict";
import { governmentSystemLabel, type PeaceTerm } from "@/lib/military/peaceTerm";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { DISCORD_COLORS, type DiscordEmbed } from "@/lib/discordWebhooks";

/** The byline every war dispatch carries. */
const DESK = "War Desk";

/** The one moment a war gets a post. Kept as a union so more can be added later. */
export type WarWireEvent = "settled";

export interface WarDispatch {
  title: string;
  /** Plain body, for the in-game news feed. */
  body: string;
  embed: DiscordEmbed;
}

const name = (id: string): string => COUNTRY_CONFIGS[id as CountryId]?.name ?? id;

/**
 * A headline that says what happened, not what the feature is called.
 *
 * A post titled "Peace terms imposed" reads as a status widget and gets skimmed
 * past; one that names the country and the consequence reads as a sentence about
 * the world.
 */
function settledTitle(conflict: ConflictDoc): string {
  const term = conflict.settlement?.term;
  const loser = conflict.settlement?.target;
  if (!term || !loser) return `${conflict.name} is over`;

  if (term.kind === "white_peace") return `${conflict.name} ends where it began`;
  if (term.kind === "regime_change") return `${name(loser)} is made to change its government`;
  if (term.kind === "demilitarisation") return `${name(loser)} is disarmed by treaty`;
  if (term.kind === "reunification") return "Germany is made one";
  if (term.kind === "region_cession") return `${name(term.cedingCountry)} cedes ${term.regionName}`;
  if (term.amount > 0) return `${name(loser)} pays for the peace`;
  return `${conflict.name} ends with nothing taken`;
}

/** Prose carrying no digits: the figures live in the fields, where they can be read. */
function settledBody(conflict: ConflictDoc, rulingPartyName?: string | null): string {
  const s = conflict.settlement;
  if (!s) {
    return (
      `${conflict.name} is over. The fighting stopped at the front line and neither ` +
      "government took anything from the other for it."
    );
  }

  const winner = name(s.imposedBy);
  const loser = name(s.target);
  const how =
    s.path === "dictated"
      ? "was in no position to refuse"
      : "agreed to the terms rather than fight on";

  if (s.term.kind === "white_peace") {
    return (
      `${conflict.name} is over on the terms it started with. Neither government ` +
      "prevailed, no border moved, and whatever the war was meant to settle is still " +
      "there to be argued over."
    );
  }
  if (s.term.kind === "regime_change") {
    // A one-party conversion is not "going to the polls" in any sense a reader
    // would recognise, and where the victor NAMED the party it is the whole
    // substance of the settlement. Reporting it as a generic change of system
    // would leave the dispatch describing something milder than what happened.
    if (s.term.targetSystem === "onePartyState") {
      // No name means the settlement named no party and the strongest bench took
      // power on its own. Saying so is more honest than implying a choice the
      // victor did not make.
      const ruler = rulingPartyName ? `under the ${rulingPartyName}` : "under its strongest party";
      return (
        `${conflict.name} is over, and ${loser} ${how}. Its government falls with the ` +
        `war and it is reconstituted as a one-party state ${ruler}, with every other ` +
        `party banned.`
      );
    }
    return (
      `${conflict.name} is over, and ${loser} ${how}. Its government falls with the war, ` +
      `and it will go to the polls as a ${governmentSystemLabel(s.term.targetSystem)}, ` +
      `a system ${winner} chose for it.`
    );
  }
  if (s.term.kind === "demilitarisation") {
    return (
      `${conflict.name} is over, and ${loser} ${how}. Its armouries stay shut to new ` +
      `orders for as long as the settlement holds, while what it already bought keeps arriving.`
    );
  }
  if (s.term.kind === "region_cession") {
    return `${name(s.term.cedingCountry)} ceded ${s.term.regionName} to ${name(s.term.receivingCountry)} under the peace agreement ending ${conflict.name}.`;
  }
  if (s.term.kind === "reunification") {
    // NAMES NEITHER PARTY, deliberately. `imposedBy` and `target` record which end of
    // the deal was written where, and for this term that says nothing about who
    // prevailed: either founder may propose it, and from the incumbent it is an offer
    // to withdraw AND concede, which stamps the WINNER as the target. Casting the
    // target as the side that gave way then reports the war exactly backwards. The
    // term settles the question rather than landing on a country, so the prose says
    // so and leaves both signatories out of the claim.
    return (
      `${conflict.name} is over, and the German question is answered on the East's ` +
      `terms: the two states become one, and the settlement is carried into a single ` +
      `German government.`
    );
  }
  if (s.term.amount > 0) {
    return (
      `${conflict.name} is over, and ${loser} ${how}. The bill falls due in its own ` +
      `currency, and ${winner} collects it.`
    );
  }
  return (
    `${conflict.name} is over. ${loser} ${how}, and neither government took anything ` +
    "from the other for it."
  );
}

/**
 * The term as one labelled field value.
 *
 * `rulingPartyName` is the party a one-party conversion installs, resolved by the
 * caller because the term stores an id and this function is pure. Absent, the
 * value simply names the system, which is what a conversion that named no party
 * actually did.
 */
export function termFieldValue(term: PeaceTerm, rulingPartyName?: string | null): string {
  if (term.kind === "white_peace") return "White peace, status quo";
  if (term.kind === "indemnity") {
    return term.amount > 0
      ? `Indemnity: ${term.amount.toLocaleString("en-US")} from ${name(term.payer)}`
      : "White peace";
  }
  if (term.kind === "regime_change") {
    // `governmentSystemLabel`, not the raw key: this string is read by players,
    // and the enum reached them verbatim as "onePartyState".
    const system = governmentSystemLabel(term.targetSystem);
    return rulingPartyName
      ? `Regime change: ${system} under the ${rulingPartyName}`
      : `Regime change: ${system}`;
  }
  if (term.kind === "demilitarisation") return `Demilitarisation: ${term.turns} turns`;
  return "German reunification";
}

/**
 * The dispatch for a war that has settled.
 *
 * Built from `conflict.settlement` where there is one, and from its absence where
 * there is not: a war whose window lapsed took no term, and that reads as a white
 * peace rather than as a missing record.
 */
export function buildSettledDispatch(
  conflict: ConflictDoc,
  rulingPartyName?: string | null
): WarDispatch {
  const title = settledTitle(conflict);
  const body = settledBody(conflict, rulingPartyName);
  const s = conflict.settlement;

  const fields: NonNullable<DiscordEmbed["fields"]> = [
    {
      name: "Outcome",
      value:
        s && s.term.kind !== "white_peace"
          ? `${name(s.imposedBy)} prevailed`
          : "The front line held",
      inline: true,
    },
    {
      name: "Terms",
      value: s ? termFieldValue(s.term, rulingPartyName) : "None taken",
      inline: true,
    },
    {
      name: "Settled by",
      value: s?.path === "dictated" ? "Force of arms" : "Negotiation",
      inline: true,
    },
  ];

  return {
    title,
    body,
    embed: {
      title,
      description: body,
      color: DISCORD_COLORS.warEscalation,
      fields,
      footer: { text: DESK },
    },
  };
}

/** Join names as prose: "A", "A and B", "A, B and C". */
function proseList(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/**
 * The dispatch for countries a mutual-defence pact has just taken into a war.
 *
 * One dispatch per alliance and defended member, not per country: a pact that
 * brings in a dozen members is one piece of news, and a dozen posts would bury it.
 * Posted only at the moment of entry (the declaration or the reconciliation that
 * enrolled them), never for an entry that already exists.
 */
export function buildTreatyEntryDispatch(input: {
  conflictName: string;
  organizationName: string;
  defending: string;
  entered: string[];
}): WarDispatch {
  const defended = name(input.defending);
  const entered = input.entered.map(name);
  const alliance = input.organizationName;
  const title =
    entered.length === 1
      ? `${entered[0]} enters the ${input.conflictName} under the ${alliance}`
      : `The ${alliance} enters the ${input.conflictName}`;
  const verb = entered.length === 1 ? "has" : "have";
  const body =
    `${defended} was declared on, and the ${alliance} binds its members to defend it. ` +
    `${proseList(entered)} ${verb} entered the ${input.conflictName} on its side.`;

  return {
    title,
    body,
    embed: {
      title,
      description: body,
      color: DISCORD_COLORS.warEscalation,
      fields: [
        { name: "Alliance", value: alliance, inline: true },
        { name: "Defending", value: defended, inline: true },
        { name: "Entered", value: entered.join(", "), inline: true },
      ],
      footer: { text: DESK },
    },
  };
}
