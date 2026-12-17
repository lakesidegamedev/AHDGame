/**
 * Browse available free NPP executives in a country, ranked by lane level,
 * track record, and personality archetype so parent CEOs can recruit or swap
 * subsidiary executives directly from the Group Console.
 */
import { ObjectId, type Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { OperatingSectorType } from "@/lib/constants/corporations";
import { gatherCaretakerAffiliations } from "@/lib/corporations/caretakerCeo";
import {
  ceoLevel,
  ceoScoutingProfile,
  type CeoScoutingProfile,
} from "@/lib/corporations/rules/nppCeoCareer";
import {
  governanceHireTerms,
  type GovernanceGrade,
  type GovernanceHireTerms,
} from "@/lib/corporations/rules/subsidiaryGovernance";
import { deriveCeoArchetype, type CeoArchetype } from "@/lib/npp/ceoArchetype";
import { nppsCollection } from "@/lib/db/repositories/npps";

export interface SubsidiaryNppCandidateView {
  id: string;
  sequentialId: number | null;
  name: string;
  level: number;
  style: CeoArchetype;
  personality: { loyalty: number; ambition: number; stubbornness: number };
  laneTurns: number;
  /** Null until scouted (>=48 turns in lane) so untested hires keep scouting mystery. */
  laneRelMarginPp: number | null;
  kpisMet: number;
  kpisMissed: number;
  scouting: CeoScoutingProfile;
  hireTerms: GovernanceHireTerms;
  bestLane: string | null;
  bestLevel: number;
}

export async function listSubsidiaryNppCandidates(
  db: Db,
  countryId: CountryId,
  lane?: OperatingSectorType,
  limit = 24,
  governanceGrade?: GovernanceGrade | string | null
): Promise<SubsidiaryNppCandidateView[]> {
  const affiliations = await gatherCaretakerAffiliations(db, countryId, {
    withTrackRecords: true,
  });
  const freeIds = [...new Set(affiliations.flatMap((a) => a.freeNpps.map((n) => n.id)))];
  if (freeIds.length === 0) return [];

  const nppDocs = await nppsCollection(db)
    .find(
      { _id: { $in: freeIds.map((id) => new ObjectId(id)) } },
      { projection: { sequentialId: 1, name: 1, personality: 1, ceoTrackRecord: 1 } }
    )
    .toArray();

  const rows: SubsidiaryNppCandidateView[] = nppDocs.map((npp) => {
    const laneRec = lane ? npp.ceoTrackRecord?.[lane] : undefined;
    const level = ceoLevel(laneRec);
    const scouting = ceoScoutingProfile(laneRec, npp.personality);
    const hireTerms = governanceHireTerms(governanceGrade, level);
    let bestLane: string | null = null;
    let bestLevel = 1;
    for (const [k, rec] of Object.entries(npp.ceoTrackRecord ?? {})) {
      const lv = ceoLevel(rec);
      if (lv > bestLevel || (lv === bestLevel && bestLane === null && (rec?.turns ?? 0) > 0)) {
        bestLevel = lv;
        bestLane = k;
      }
    }
    return {
      id: npp._id.toString(),
      sequentialId: npp.sequentialId ?? null,
      name: npp.name,
      level,
      style: deriveCeoArchetype(npp.personality),
      personality: {
        loyalty: Math.round(npp.personality?.loyalty ?? 50),
        ambition: Math.round(npp.personality?.ambition ?? 50),
        stubbornness: Math.round(npp.personality?.stubbornness ?? 50),
      },
      laneTurns: laneRec?.turns ?? 0,
      laneRelMarginPp: scouting.scouted ? Math.round((laneRec?.relMarginPp ?? 0) * 10) / 10 : null,
      kpisMet: laneRec?.kpisMet ?? 0,
      kpisMissed: laneRec?.kpisMissed ?? 0,
      scouting,
      hireTerms,
      bestLane,
      bestLevel,
    };
  });

  rows.sort(
    (a, b) =>
      b.level - a.level ||
      (b.laneRelMarginPp ?? -999) - (a.laneRelMarginPp ?? -999) ||
      b.laneTurns - a.laneTurns ||
      b.bestLevel - a.bestLevel ||
      a.name.localeCompare(b.name)
  );
  return rows.slice(0, Math.max(1, Math.min(50, limit)));
}
