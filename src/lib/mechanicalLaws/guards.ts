/**
 * Command-time guards for the Subsidiary Limits and Foreign Investment Acts:
 * refuse an action that would create a new breach. A breach that arises some
 * other way (a law tightening, a resting order filling) is caught by the turn's
 * compliance pass and gets a 48-turn deadline instead.
 *
 * Both return null when allowed, or `{ status: 400, error }`, the same shape as
 * the CEO self-acquisition cap, so call sites keep their two-line pattern.
 */
import type { Db, ObjectId } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import type { CountryId } from "@/lib/constants/countries";
import { getControllingCorporateParent } from "@/lib/corporations/corporateOwnership";
import { getMechanicalLawLevels } from "./levels";
import { controlGroups } from "./enforcementRules";
import {
  DOMINANT_CROSS_OWNERSHIP_TRIGGER_SHARE_PERCENT,
  DOMINANT_HORIZONTAL_CROSS_OWNERSHIP_CAP_PERCENT,
  effectiveForeignInvestmentRule,
  horizontalCrossOwnershipCapForLevel,
  subsidiaryCapForLevel,
} from "./rules";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import { lawLever } from "@/lib/resetLegislation/rules/lawLevers";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";

export interface HorizontalReviewBasis {
  buyerRoot: string;
  targetRoot: string;
  sectorType: Corporation["type"];
  buyerMarketShare: number;
  capPercent: number;
  lawLevel: number;
}

export interface LawRejection {
  status: 400;
  error: string;
  horizontal?: HorizontalReviewBasis;
}

type ControlFields = Pick<
  Corporation,
  | "_id"
  | "countryId"
  | "shareholders"
  | "totalShares"
  | "superShareMultiplier"
  | "subsidiaryFormalizedAtTurn"
>;

const CONTROL_PROJECTION = {
  _id: 1,
  countryId: 1,
  shareholders: 1,
  totalShares: 1,
  superShareMultiplier: 1,
  subsidiaryFormalizedAtTurn: 1,
} as const;

/**
 * The corporation at the top of `corp`'s control chain (itself when nothing
 * controls it). One read of the control table, then an in-memory walk bounded
 * by the number of companies, so a cycle cannot loop.
 */
export async function controllingRoot(db: Db, corp: ControlFields): Promise<ControlFields> {
  if (!getControllingCorporateParent(corp as Corporation)) return corp;
  const all = (await corporationsCollection(db)
    .find({}, { projection: CONTROL_PROJECTION })
    .toArray()) as ControlFields[];
  const byId = new Map(all.map((c) => [c._id.toString(), c]));
  let current = corp;
  const seen = new Set<string>([corp._id.toString()]);
  for (let hop = 0; hop < all.length; hop++) {
    const parent = getControllingCorporateParent(current as Corporation);
    const next = parent ? byId.get(parent.corporationId.toString()) : undefined;
    if (!next || seen.has(next._id.toString())) return current;
    seen.add(next._id.toString());
    current = next;
  }
  return current;
}

/**
 * Refuse adding one more subsidiary in `countryId` to the group headed by
 * `parent` when that would exceed the country's Subsidiary Limits Act.
 * Counts every company the group controls with more than half the votes and
 * headquarters in that country. Reads the corporations once.
 */
export async function assertSubsidiaryWithinCap(
  db: Db,
  parent: ControlFields,
  countryId: string,
  excludeCorpId?: ObjectId
): Promise<LawRejection | null> {
  const levels = await getMechanicalLawLevels(db, countryId as CountryId);
  const cap = subsidiaryCapForLevel(levels.subsidiaryLimits);
  if (cap == null) return null;
  const root = await controllingRoot(db, parent);
  const corps = (await corporationsCollection(db)
    .find({}, { projection: CONTROL_PROJECTION })
    .toArray()) as ControlFields[];
  const rows = corps.map((c) => {
    const p = getControllingCorporateParent(c as Corporation);
    return {
      id: c._id.toString(),
      countryId: c.countryId,
      ...(p ? { parentId: p.corporationId.toString() } : {}),
    };
  });
  const { rootByCorpId } = controlGroups(rows);
  const rootId = root._id.toString();
  const existing = rows.filter(
    (r) =>
      r.id !== rootId &&
      r.id !== excludeCorpId?.toString() &&
      r.countryId === countryId &&
      rootByCorpId.get(r.id) === rootId
  ).length;
  if (existing + 1 <= cap) return null;
  return {
    status: 400,
    error: `This country's Subsidiary Limits Act allows a group at most ${cap} subsidiaries here, and your group already runs ${existing}.`,
  };
}

async function loadForeignOwnershipStrictness(db: Db, countryId: CountryId): Promise<number> {
  const col = federalBudgetCollection(db);
  if (typeof col?.findOne !== "function") return 0;
  const doc = await col.findOne(
    { _id: getNationalBudgetId(countryId) },
    { projection: { lawLevers: 1 } }
  );
  return lawLever(doc?.lawLevers, "foreignOwnershipStrictness");
}

/**
 * Refuse a corporate buyer gaining control of a company in a country whose
 * Foreign Investment Act or phased `foreignOwnershipStrictness` law bars,
 * caps, or screens foreign-controlled subsidiaries when the buyer's group is
 * headquartered elsewhere.
 */
export async function assertForeignControlAllowed(
  db: Db,
  buyer: ControlFields,
  target: Pick<Corporation, "countryId"> &
    Partial<Pick<Corporation, "shareholders" | "totalShares">>,
  options: {
    viaMarket?: boolean;
    /** Preloaded host-country `foreignOwnershipStrictness` lever (-2..+2); avoids a budget read. */
    foreignOwnershipStrictness?: number;
    /** Optional post-trade foreign ownership percent to check against strictness share caps. */
    proposedForeignSharePct?: number;
    /** Optional shares being added by `buyer` on `target` to compute post-trade share percent. */
    addedShares?: number;
  } = {}
): Promise<LawRejection | null> {
  const root = await controllingRoot(db, buyer);
  if (root.countryId === target.countryId) return null;
  const targetCountry = target.countryId as CountryId;
  const [levels, strictness] = await Promise.all([
    getMechanicalLawLevels(db, targetCountry),
    options.foreignOwnershipStrictness !== undefined
      ? Promise.resolve(options.foreignOwnershipStrictness)
      : loadForeignOwnershipStrictness(db, targetCountry),
  ]);
  const rule = effectiveForeignInvestmentRule(levels.foreignInvestment, strictness);
  // Screening (and the share caps, which include it) reviews foreign takeovers
  // through merger review, which only acquisitions and takeovers go through.
  if (options.viaMarket && (rule.kind === "screening" || rule.kind === "cap")) {
    return {
      status: 400,
      error:
        "This country's Foreign Investment Act screens foreign takeovers. A group headquartered abroad must make an acquisition offer, which the competition authority reviews, instead of buying control on the market.",
    };
  }
  if (rule.kind === "cap") {
    const afterSharePct =
      typeof options.proposedForeignSharePct === "number" &&
      Number.isFinite(options.proposedForeignSharePct)
        ? options.proposedForeignSharePct
        : typeof options.addedShares === "number" &&
            Number.isFinite(options.addedShares) &&
            (target.totalShares ?? 0) > 0
          ? (((target.shareholders?.find((s) => s.corporationId?.equals(buyer._id))?.shares ?? 0) +
              options.addedShares) /
              target.totalShares!) *
            100
          : undefined;
    if (afterSharePct !== undefined && afterSharePct > rule.maxIndustrySharePct) {
      return {
        status: 400,
        error: `This country's foreign ownership rules cap foreign corporate stakes at ${rule.maxIndustrySharePct}% of shares.`,
      };
    }
  }
  if (rule.kind !== "ban") return null;
  return {
    status: 400,
    error:
      "This country's Foreign Investment Act bans foreign-controlled subsidiaries, so a group headquartered abroad cannot take control of a company here.",
  };
}

/**
 * Whether buying `addedShares` more would give `buyerId` more than half of
 * `target`'s shares (plain share count; supershares are rare and the turn's
 * compliance pass covers them).
 */
export function wouldGainControl(
  target: Pick<Corporation, "shareholders" | "totalShares">,
  buyerId: ObjectId,
  addedShares: number
): boolean {
  const total = target.totalShares ?? 0;
  if (!(total > 0)) return false;
  const held = target.shareholders?.find((s) => s.corporationId?.equals(buyerId))?.shares ?? 0;
  return held * 2 <= total && (held + addedShares) * 2 > total;
}

/**
 * Refuse accumulating a corporate stake in a same-sector competitor in
 * `target.countryId` when either:
 *  - Competition Act >= 1 and the buyer's group is already over-concentrated
 *    (>=25% national industry share) in an overlapping sector -> capped at 10%.
 *  - Competition Act is level 3 (25% cap) or level 4 (15% cap) in an
 *    overlapping sector regardless of current share.
 * Level 0 ("No Antitrust") and stakes <=10% always pass without querying.
 */
export async function assertHorizontalCrossOwnershipAllowed(
  db: Db,
  buyer: ControlFields,
  target: ControlFields,
  addedShares: number
): Promise<LawRejection | null> {
  if (buyer._id.equals(target._id) || !(addedShares > 0)) return null;
  const total = target.totalShares ?? 0;
  if (!(total > 0)) return null;
  const levels = await getMechanicalLawLevels(db, target.countryId as CountryId);
  if (levels.competition < 1) return null;
  const generalCap = horizontalCrossOwnershipCapForLevel(levels.competition);
  const held = target.shareholders?.find((s) => s.corporationId?.equals(buyer._id))?.shares ?? 0;
  const afterPct = ((held + addedShares) / total) * 100;
  if (afterPct <= DOMINANT_HORIZONTAL_CROSS_OWNERSHIP_CAP_PERCENT) return null;

  const corps = (await corporationsCollection(db)
    .find({}, { projection: CONTROL_PROJECTION })
    .toArray()) as ControlFields[];
  const rows = corps.map((c) => {
    const p = getControllingCorporateParent(c as Corporation);
    return {
      id: c._id.toString(),
      countryId: c.countryId,
      ...(p ? { parentId: p.corporationId.toString() } : {}),
    };
  });
  const { rootByCorpId, membersByRootId } = controlGroups(rows);
  const buyerRoot = rootByCorpId.get(buyer._id.toString()) ?? buyer._id.toString();
  const targetRoot = rootByCorpId.get(target._id.toString()) ?? target._id.toString();
  if (buyerRoot === targetRoot) return null;

  const buyerMembers = [...(membersByRootId.get(buyerRoot) ?? [buyerRoot])];
  const targetMembers = [...(membersByRootId.get(targetRoot) ?? [targetRoot])];
  const buyerSet = new Set(buyerMembers);
  const targetSet = new Set(targetMembers);
  const countrySectors = await corporateSectorsCollection(db)
    .find(
      { countryId: target.countryId },
      { projection: { corporationId: 1, sectorType: 1, realizedRevenue: 1, revenue: 1 } }
    )
    .toArray();
  const buyerSectors = new Set<Corporation["type"]>();
  const targetSectors = new Set<Corporation["type"]>();
  const totalRevBySector = new Map<string, number>();
  const buyerRevBySector = new Map<string, number>();
  for (const s of countrySectors) {
    const cid = s.corporationId.toString();
    const rev =
      typeof s.realizedRevenue === "number" && s.realizedRevenue > 0
        ? s.realizedRevenue
        : typeof s.revenue === "number" && s.revenue > 0
          ? s.revenue
          : 0;
    if (rev > 0) {
      totalRevBySector.set(s.sectorType, (totalRevBySector.get(s.sectorType) ?? 0) + rev);
    }
    if (buyerSet.has(cid)) {
      buyerSectors.add(s.sectorType);
      if (rev > 0) {
        buyerRevBySector.set(s.sectorType, (buyerRevBySector.get(s.sectorType) ?? 0) + rev);
      }
    } else if (targetSet.has(cid)) {
      targetSectors.add(s.sectorType);
    }
  }

  let firstOverlap: Corporation["type"] | null = null;
  let dominantOverlap: { sectorType: Corporation["type"]; sharePct: number } | null = null;
  for (const st of buyerSectors) {
    if (!targetSectors.has(st)) continue;
    if (!firstOverlap) firstOverlap = st;
    const totalRev = totalRevBySector.get(st) ?? 0;
    const buyerRev = buyerRevBySector.get(st) ?? 0;
    if (totalRev > 0) {
      const sharePct = (buyerRev / totalRev) * 100;
      if (
        sharePct >= DOMINANT_CROSS_OWNERSHIP_TRIGGER_SHARE_PERCENT &&
        (!dominantOverlap || sharePct > dominantOverlap.sharePct)
      ) {
        dominantOverlap = { sectorType: st, sharePct };
      }
    }
  }
  if (!firstOverlap) return null;

  const reviewBasis = (sectorType: Corporation["type"], capPercent: number) => ({
    buyerRoot,
    targetRoot,
    sectorType,
    capPercent,
    lawLevel: levels.competition,
    buyerMarketShare:
      (100 * (buyerRevBySector.get(sectorType) ?? 0)) / (totalRevBySector.get(sectorType) || 1),
  });
  if (dominantOverlap) {
    return {
      status: 400,
      horizontal: reviewBasis(
        dominantOverlap.sectorType,
        DOMINANT_HORIZONTAL_CROSS_OWNERSHIP_CAP_PERCENT
      ),
      error: `Your group already holds ${Math.round(dominantOverlap.sharePct)}% of the ${dominantOverlap.sectorType} industry in ${target.countryId}, so you cannot buy more than ${DOMINANT_HORIZONTAL_CROSS_OWNERSHIP_CAP_PERCENT}% of a competitor in that sector on the open market.`,
    };
  }
  if (generalCap != null && afterPct > generalCap) {
    return {
      status: 400,
      horizontal: reviewBasis(firstOverlap, generalCap),
      error: `This country's Competition Act caps cross-ownership in a same-sector competitor (${firstOverlap}) at ${generalCap}%. Make a formal acquisition offer for competition review instead of accumulating a larger market stake.`,
    };
  }
  return null;
}
