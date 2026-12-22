import type { Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import { billsCollection } from "@/lib/db/repositories/bills";
import { stateBillsCollection } from "@/lib/db/repositories/stateBills";
import { billVotePositions } from "@/lib/legislature/votePositions";
import { clamp } from "@/lib/numeric/rules";
import type { ElectionCandidate } from "@/lib/db/types/election";
import type { EnrichedCandidate } from "./types";

const RECENT_NATIONAL_BILLS_LIMIT = 60;
const RECENT_STATE_BILLS_LIMIT = 40;
const MIN_VOTE_WEIGHT = 1.5;
const MAX_RECORD_BLEND = 0.45;
const BLEND_PER_VOTE_WEIGHT = 0.08;

export interface BillVoteRecordEntry {
  vote: "for" | "against";
  economic?: number;
  social?: number;
}

function summarizeProvisionTargets(
  records: readonly BillVoteRecordEntry[],
  axis: "economic" | "social"
) {
  let weightedSum = 0;
  let totalWeight = 0;
  for (const entry of records) {
    const target = entry[axis];
    if (typeof target !== "number" || !Number.isFinite(target)) continue;
    if (entry.vote === "for") {
      weightedSum += clamp(target, -5, 5);
      totalWeight += 1;
    } else if (Math.abs(target) >= 0.5) {
      const counterSignal = clamp(
        -Math.sign(target) * Math.min(3.5, Math.abs(target) * 0.8),
        -5,
        5
      );
      weightedSum += counterSignal * 0.5;
      totalWeight += 0.5;
    }
  }
  return {
    mean: totalWeight > 0 ? weightedSum / totalWeight : 0,
    totalWeight,
  };
}

/**
 * Blend a candidate's stated ideology slider with their revealed roll-call bill
 * votes when at least MIN_VOTE_WEIGHT substantive votes are on record. Up to
 * 45% of evaluated position comes from real floor votes so incumbents cannot
 * dodge unpopular or extreme legislative records via profile sliders alone.
 */
export function computeRevealedPositionFromBills(args: {
  sliderEP: number;
  sliderSP: number;
  records: readonly BillVoteRecordEntry[] | undefined;
}): { charEP: number; charSP: number } {
  if (!args.records || args.records.length === 0) {
    return { charEP: args.sliderEP, charSP: args.sliderSP };
  }
  const econ = summarizeProvisionTargets(args.records, "economic");
  const soc = summarizeProvisionTargets(args.records, "social");

  const charEP =
    econ.totalWeight >= MIN_VOTE_WEIGHT
      ? clamp(
          args.sliderEP *
            (1 - Math.min(MAX_RECORD_BLEND, econ.totalWeight * BLEND_PER_VOTE_WEIGHT)) +
            econ.mean * Math.min(MAX_RECORD_BLEND, econ.totalWeight * BLEND_PER_VOTE_WEIGHT),
          -5,
          5
        )
      : args.sliderEP;
  const charSP =
    soc.totalWeight >= MIN_VOTE_WEIGHT
      ? clamp(
          args.sliderSP *
            (1 - Math.min(MAX_RECORD_BLEND, soc.totalWeight * BLEND_PER_VOTE_WEIGHT)) +
            soc.mean * Math.min(MAX_RECORD_BLEND, soc.totalWeight * BLEND_PER_VOTE_WEIGHT),
          -5,
          5
        )
      : args.sliderSP;
  return { charEP, charSP };
}

function indexBillVotes(
  out: Map<string, BillVoteRecordEntry[]>,
  provisions: Parameters<typeof billVotePositions>[0] | undefined,
  voteMaps: Array<Record<string, "for" | "against" | "abstain"> | undefined>
): void {
  if (!provisions || provisions.length === 0) return;
  const stances = billVotePositions(provisions);
  if (stances.length === 0) return;

  const econValues = stances
    .map((s) => s.economic)
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  const socValues = stances
    .map((s) => s.social)
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  if (econValues.length === 0 && socValues.length === 0) return;

  const meanEcon =
    econValues.length > 0 ? econValues.reduce((s, v) => s + v, 0) / econValues.length : undefined;
  const meanSoc =
    socValues.length > 0 ? socValues.reduce((s, v) => s + v, 0) / socValues.length : undefined;

  for (const voteMap of voteMaps) {
    if (!voteMap) continue;
    for (const [voterKey, vote] of Object.entries(voteMap)) {
      if (vote !== "for" && vote !== "against") continue;
      const list = out.get(voterKey) ?? [];
      list.push({ vote, economic: meanEcon, social: meanSoc });
      out.set(voterKey, list);
    }
  }
}

/** Load recent national bill voting records for a country keyed by voter key. */
export async function loadNationalBillVoteRecords(
  db: Db,
  countryId: CountryId
): Promise<Map<string, BillVoteRecordEntry[]>> {
  const col = billsCollection(db);
  if (typeof col.find !== "function") return new Map();

  const bills = await col
    .find(
      {
        countryId,
        status: {
          $in: [
            "signed",
            "veto_override",
            "vetoed",
            "override_failed",
            "failed",
            "passed_origin",
            "enrolled",
            "active",
            "active_other",
            "active_both",
            "ratified",
          ],
        },
      },
      {
        sort: { _id: -1 },
        limit: RECENT_NATIONAL_BILLS_LIMIT,
        projection: { provisions: 1, votes: 1, otherChamberVotes: 1 },
      }
    )
    .toArray();

  const out = new Map<string, BillVoteRecordEntry[]>();
  for (const bill of bills) {
    indexBillVotes(out, bill.provisions, [bill.votes, bill.otherChamberVotes]);
  }
  return out;
}

/** Load recent state bill voting records for a region keyed by voter key. */
export async function loadStateBillVoteRecords(
  db: Db,
  countryId: CountryId,
  stateId: string
): Promise<Map<string, BillVoteRecordEntry[]>> {
  const col = stateBillsCollection(db);
  if (typeof col.find !== "function") return new Map();

  const bills = await col
    .find(
      { countryId, stateId },
      {
        sort: { _id: -1 },
        limit: RECENT_STATE_BILLS_LIMIT,
        projection: { provisions: 1, votes: 1 },
      }
    )
    .toArray();

  const out = new Map<string, BillVoteRecordEntry[]>();
  for (const bill of bills) {
    indexBillVotes(out, bill.provisions, [bill.votes]);
  }
  return out;
}

/** Apply merged national + state revealed bill positions to enriched candidates. */
export function applyVotingRecordPositions(args: {
  enriched: readonly EnrichedCandidate[];
  candidates: readonly ElectionCandidate[];
  nationalRecords: ReadonlyMap<string, readonly BillVoteRecordEntry[]> | undefined;
  stateRecords?: ReadonlyMap<string, readonly BillVoteRecordEntry[]> | undefined;
}): EnrichedCandidate[] {
  if (!args.nationalRecords?.size && !args.stateRecords?.size) {
    return [...args.enriched];
  }
  const nppKeyByCandidateId = new Map<string, string>();
  for (const cand of args.candidates) {
    if (cand.isNPP && cand.nppId) {
      nppKeyByCandidateId.set(cand._id.toString(), `npp_${cand.nppId.toString()}`);
    }
  }
  return args.enriched.map((ec) => {
    const voterKey = nppKeyByCandidateId.get(ec.candidateId) ?? ec.characterId;
    const nat = args.nationalRecords?.get(voterKey) ?? [];
    const st = args.stateRecords?.get(voterKey) ?? [];
    if (nat.length === 0 && st.length === 0) return ec;
    const combined = nat.length > 0 && st.length > 0 ? [...nat, ...st] : nat.length > 0 ? nat : st;
    const blended = computeRevealedPositionFromBills({
      sliderEP: ec.charEP,
      sliderSP: ec.charSP,
      records: combined,
    });
    if (blended.charEP === ec.charEP && blended.charSP === ec.charSP) return ec;
    return { ...ec, charEP: blended.charEP, charSP: blended.charSP };
  });
}
