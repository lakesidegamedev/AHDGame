// The defect ledger: every corruption-class bug whose fix has two halves.
//
// Adding a defect:
//   1. Write the DETECTOR first. If you cannot count the bad rows, you cannot
//      prove the heal worked.
//   2. Create src/lib/remediation/defects/<id>.ts exporting `defect: Defect`.
//   3. Import and append below.
//   4. Pin codeFix.requiredCommit once the code half merges, so the code gate
//      refuses to heal an env the fix has not reached.
//
// Not here: schema cutovers and one-shot, non-idempotent data moves are
// migrations (src/lib/migrations/registry.ts).

import { defect as orphanNullPartySeats } from "./defects/AHD-951-orphan-null-party-seats";
import { defect as commandEconomyPrivateSectorOwnership } from "./defects/AHD-command-economy-private-sector-ownership";
import { defect as defenceSupplierWindfall } from "./defects/AHD-defence-supplier-windfall";
import { defect as vfBankRestitution } from "./defects/AHD-1267-vf-bank-restitution";
import { defect as injectedBankRestoration } from "./defects/AHD-1694-injected-bank-restoration";
import { defect as greenbaumRestoration } from "./defects/AHD-1694-greenbaum-restoration";
import { defect as monroeBankRestoration } from "./defects/AHD-1749-monroe-bank-restoration";
import { defect as greenbaumBankRestoration1910 } from "./defects/AHD-1910-greenbaum-bank-restoration";
import { defect as mergedStateExtraction } from "./defects/AHD-1271-merged-state-extraction";
import { defect as freightOverbillingRestitution } from "./defects/AHD-1448-freight-overbilling-restitution";
import { defect as sovereignMaturityStrandedPayout } from "./defects/AHD-sovereign-maturity-stranded-payout";
import { defect as sovereignCouponArrears } from "./defects/AHD-sovereign-coupon-arrears";
import { defect as sovereignRolloverWall } from "./defects/AHD-sovereign-rollover-wall";
import { defect as wholePlantsConversion } from "./defects/AHD-whole-plants-conversion";
import { defect as directPresidentRunoffs } from "./defects/AHD-direct-president-runoffs";
import { defect as openingBudgets2027 } from "./defects/AHD-2027-opening-budgets";
import { defect as openingProgramFit } from "./defects/AHD-2027-opening-program-fit";
import type { Defect } from "./types";

export const DEFECTS: Defect[] = [
  //, vacate bug stranded seatsHeld on holder-less blocs; tallies skip
  // null-party rows so the seats read as vacant.
  orphanNullPartySeats,
  commandEconomyPrivateSectorOwnership,
  defenceSupplierWindfall,
  // Pre-fix hostile merger deleted Vermont Finance's live bank with the
  // shell. Restitutes Hunt Oil's owner residual and the household book
  // stranded out of the money supply.
  vfBankRestitution,
  // Incident: central bank liquidity injections booked interest-bearing
  // debt on banks that never asked for it; the interest failed or revoked
  // them. Refunds the interest and reopens the closed banks.
  injectedBankRestoration,
  // Incident, Greenbaum Group: a solvent bond-heavy bank failed the
  // cash-only run test (code fix). Return the
  // 3.005B posted capital from the USD insurance fund and reopen the bank.
  greenbaumRestoration,
  // The turn-601 frozen deposit resolution left Monroe Indrustry's
  // universal bank closed with its household book moved to the central bank.
  monroeBankRestoration,
  // Matured bills were marked twice, the owner withdrew against the inflated
  // equity and the instant net-asset rule closed the bank. Reverse the
  // resolution and mint the owner-approved gap.
  greenbaumBankRestoration1910,
  // Extraction is the one SOE sector gated on a per-state
  // `country:state` capacity key, so a country merge strands every state it
  // absorbs. Reunification left the eleven western Laender with no extraction
  // sector and the Ruhr, the Saar and the Niedersachsen gas fields unreachable.
  mergedStateExtraction,
  // Canonical freight billing charged a full day's bill every
  // hourly turn. Credits overcharged buyers once; haulers keep their surplus.
  freightOverbillingRestitution,
  // Sovereign maturity payouts whose unapplied credit legs named a shared
  // central bank by country id or a deleted holder stayed partial forever;
  // this re-points any that still strand.
  sovereignMaturityStrandedPayout,
  // Maturity refinancing split each sovereign series into one bond per
  // maturing claim and path, so walls of thousands of identical bonds formed.
  // Folds every plain series into one bond; moves no money.
  sovereignRolloverWall,
  // Unfunded Treasuries kept one coupon claim per bond per unpaid turn, so the
  // open queue reached millions of documents. Folds them into one claim per
  // budget, turn, currency and payee group; moves no money.
  sovereignCouponArrears,
  // Whole plants: one-time recount of every sector to whole plants before
  // gameConfig.wholePlantsStage is switched on; part-plants are credited.
  wholePlantsConversion,
  // Two-round presidencies left empty because the runoff could not open.
  directPresidentRunoffs,
  openingBudgets2027,
  openingProgramFit,
];

export function getDefect(id: string): Defect | undefined {
  return DEFECTS.find((defect) => defect.id === id);
}

export function requireDefect(id: string): Defect {
  const defect = getDefect(id);
  if (!defect) {
    throw new Error(
      `[remediation] unknown defect "${id}". Known: ${DEFECTS.map((d) => d.id).join(", ")}`
    );
  }
  return defect;
}

/**
 * Structural checks on the ledger itself, asserted by registry.test.ts so a bad
 * entry fails CI rather than failing in front of prod data.
 */
export function validateRegistry(defects: Defect[] = DEFECTS): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();

  for (const defect of defects) {
    if (seen.has(defect.id)) problems.push(`duplicate defect id "${defect.id}"`);
    seen.add(defect.id);

    if (!defect.idempotent) {
      problems.push(
        `${defect.id}: heals must be idempotent — a non-idempotent repair is a migration`
      );
    }
    if (defect.envs.length === 0) problems.push(`${defect.id}: no envs registered`);
    if (defect.guards.length === 0) {
      problems.push(`${defect.id}: declares no guards — at minimum every heal needs a cap`);
    }
    if (!defect.guards.some((g) => /^max-affected:\d+$/.test(g))) {
      problems.push(`${defect.id}: no max-affected cap — unbounded heals are refused`);
    }
    if (defect.mintsMoney === true && !defect.title) {
      problems.push(`${defect.id}: declares mintsMoney without explanation`);
    }

    // The seed question is mandatory to ANSWER, not mandatory to answer well:
    // "unknown" is allowed and warned about at plan time. What is refused is
    // omitting it, because a heal against a bad seed is undone by the next
    // world reset and nobody discovers that until it happens.
    if (!defect.seedFix) {
      problems.push(
        `${defect.id}: no seedFix — state whether a seed reproduces this ("unknown" is allowed)`
      );
    } else if (defect.seedFix.status === "not-needed" && !defect.seedFix.note) {
      problems.push(
        `${defect.id}: seedFix "not-needed" needs a note saying why a seed cannot produce this`
      );
    }
  }

  return problems;
}
