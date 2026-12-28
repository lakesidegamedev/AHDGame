/**
 * A host country's licence actions against a named foreign company.
 * Portable: no database, clock, rng, env, or network access.
 */

/** Restrict stops new sites; suspend also slows the running ones; revoke winds them down. */
export const LICENCE_ACTIONS = ["restrict", "suspend", "revoke"] as const;
export type LicenceAction = (typeof LICENCE_ACTIONS)[number];

export const BAN_JUSTIFICATIONS = [
  "national_security",
  "sanctions",
  "antitrust",
  "commercial",
] as const;
export type BanJustification = (typeof BAN_JUSTIFICATIONS)[number];

export const LICENCE_SUSPENSION_TURNS = 24;
export const LICENCE_SUSPENDED_CAPACITY_PERCENT = 50;
/** Turns a revoked company may keep selling output while it finds buyers for its sites. */
export const LICENCE_REVOCATION_NOTICE_TURNS = 12;
export const LICENCE_REVOCATION_TURNS = 48;

export interface LicenceCapacityPhase {
  capacityPercent: number;
  startsTurn: number;
  /** Exclusive. */
  expiresTurn: number;
}

/** Capacity phases of one action. The turn after it is signed is the first one affected. */
export function licenceCapacityPhases(
  action: LicenceAction,
  createdTurn: number
): LicenceCapacityPhase[] {
  if (action === "restrict") return [];
  const startsTurn = createdTurn + 1;
  if (action === "suspend")
    return [
      {
        capacityPercent: LICENCE_SUSPENDED_CAPACITY_PERCENT,
        startsTurn,
        expiresTurn: startsTurn + LICENCE_SUSPENSION_TURNS,
      },
    ];
  const idleFrom = startsTurn + LICENCE_REVOCATION_NOTICE_TURNS;
  return [
    { capacityPercent: LICENCE_SUSPENDED_CAPACITY_PERCENT, startsTurn, expiresTurn: idleFrom },
    {
      capacityPercent: 0,
      startsTurn: idleFrom,
      expiresTurn: startsTurn + LICENCE_REVOCATION_TURNS,
    },
  ];
}

/** First turn the company may enter again. A plain restriction stands until lifted. */
export function licenceExpiryTurn(action: LicenceAction, createdTurn: number): number | undefined {
  return licenceCapacityPhases(action, createdTurn).at(-1)?.expiresTurn;
}

const REASON_TEXT: Record<BanJustification, string> = {
  national_security: "national security",
  sanctions: "sanctions",
  antitrust: "competition law",
  commercial: "commercial reasons",
};

/** Public notice of a suspension or revocation, plus what the company can do about it. */
export function licenceNotice(input: {
  action: Exclude<LicenceAction, "restrict">;
  hostName: string;
  companyName: string;
  industry: string;
  reason: BanJustification;
}): { title: string; message: string; advice: string } {
  const scope = `${input.companyName} in ${input.industry}`;
  if (input.action === "suspend")
    return {
      title: `${input.hostName} suspends ${input.companyName}`,
      message: `${input.hostName} has suspended the licence of ${scope}, citing ${REASON_TEXT[input.reason]}. Its sites there run at up to ${LICENCE_SUSPENDED_CAPACITY_PERCENT}% for ${LICENCE_SUSPENSION_TURNS} turns.`,
      advice: "You can still sell sites. New sites are blocked until the suspension ends.",
    };
  return {
    title: `${input.hostName} revokes the licence of ${input.companyName}`,
    message: `${input.hostName} has revoked the licence of ${scope}, citing ${REASON_TEXT[input.reason]}. Its sites there run at up to ${LICENCE_SUSPENDED_CAPACITY_PERCENT}% for ${LICENCE_REVOCATION_NOTICE_TURNS} turns, then stand idle. It may return after ${LICENCE_REVOCATION_TURNS} turns.`,
    advice: "You keep the sites and can sell them at any time.",
  };
}

export interface BanEvidence {
  /** The host and the company's home country are at war. */
  atWar: boolean;
  /** The host already embargoes the company's home country. */
  embargoed: boolean;
  /** A competition authority has a case or a divestiture order against the company. */
  antitrustRecord: boolean;
}

/** A stated reason with nothing behind it is judged as a commercial ban. */
export function supportedJustification(
  stated: BanJustification,
  evidence: BanEvidence
): BanJustification {
  if (stated === "national_security" && (evidence.atWar || evidence.embargoed)) return stated;
  if (stated === "sanctions" && evidence.embargoed) return stated;
  if (stated === "antitrust" && evidence.antitrustRecord) return stated;
  return "commercial";
}

const BAN_INFAMY: Record<BanJustification, number> = {
  national_security: 1,
  sanctions: 1.5,
  antitrust: 0.5,
  commercial: 6,
};

/** Infamy the signing minister takes, by supported reason and the company's conduct. */
export function computeCompanyBanInfamyDelta(input: {
  justification: BanJustification;
  targetEthicsScore: number;
}): number {
  const conduct = input.targetEthicsScore < 40 ? -1 : input.targetEthicsScore >= 80 ? 2 : 0;
  return Math.max(0, BAN_INFAMY[input.justification] + conduct);
}
