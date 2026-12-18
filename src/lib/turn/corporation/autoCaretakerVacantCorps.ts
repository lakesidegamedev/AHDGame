/**
 * What happens to a corporation whose CEO left, retired or was removed. Each turn
 * installCaretakersForVacantCorps gives every CEO-less player corp
 * (isEligibleForAutoCaretaker) a free in-country NPP as caretaker CEO, so the corp
 * keeps running and keeps its value instead of shedding 10% of its sectors a turn.
 * An idle but still seated CEO is not replaced.
 */
/**
 * Auto-install NPP caretakers on corporations left CEO-less by a HARD DEPARTURE.
 *
 * When a human CEO retires, relocates, resigns, loses residency, is deleted, or
 * is evicted as a banned shareholder, those paths set `ceoVacant: true`. Without
 * a replacement the corp bleeds 10%/turn of its sectors to the unowned pool
 * (`vacantCeoSectorShed`) until hollowed out.
 *
 * This pass runs each turn BEFORE the vacant/inactive sheds and installs a free
 * in-country NPP as operating CEO (`ceoType:"npp"`), so the corp runs through
 * the already-clamped NPP corp brain instead of dying. Gated per country at
 * `nppAutonomyAtLeast(countryId, "v2")`.
 *
 * Scope: only `ceoVacant` corps. Mere CEO *inactivity* never sets `ceoVacant`
 * (handled by `inactiveCeoSectorShed`), so an idle-but-seated CEO is NOT
 * auto-caretaken here.
 */

import type { Db } from "mongodb";
import { ObjectId } from "mongodb";
import type { Corporation } from "@/lib/db/types";
import type { CorporationLookups } from "./types";
import { nppAutonomyAtLeast } from "@/lib/nppAutonomy/featureFlag";
import { NPP_ENGINE_6_LEVEL } from "@/lib/nppAutonomy/engineVersion";
import {
  corporationLane,
  gatherCaretakerAffiliations,
  pickCaretakerNpp,
  installCaretakerForVacantCorp,
  reseatStrandedCaretaker,
} from "@/lib/corporations/caretakerCeo";
import { hasHumanOwner } from "@/lib/corporations/ownerIdentity";

/**
 * Pure eligibility predicate: a player-owned corp with no seated CEO that is not
 * already NPP-run or caretaken, and is not a state/nationalized/suspended shell.
 * Mirrors the exclusions in `vacantCeoSectorShed.shouldShedSectors` so exactly
 * the corps that would otherwise shed become caretaker candidates.
 */
export function isEligibleForAutoCaretaker(
  corp: Pick<
    Corporation,
    | "ceoVacant"
    | "ceoId"
    | "ceoType"
    | "caretakerCeo"
    | "countryOwnerId"
    | "isNationalized"
    | "suspended"
  >
): boolean {
  if (corp.countryOwnerId != null) return false;
  if (corp.isNationalized) return false;
  if (corp.suspended) return false;
  if (corp.ceoType === "npp") return false;
  if (corp.caretakerCeo) return false;
  return corp.ceoVacant === true || corp.ceoId == null;
}

/**
 * A caretaken player corp whose operating seat was marked vacant. Without a
 * re-seat it sheds sectors every turn while its owner's stash says an NPP is
 * running it, and the plain vacancy path above skips it because of the stash.
 */
export function isStrandedCaretaker(
  corp: Pick<
    Corporation,
    "ceoVacant" | "caretakerCeo" | "countryOwnerId" | "isNationalized" | "suspended"
  >
): boolean {
  if (corp.countryOwnerId != null) return false;
  if (corp.isNationalized) return false;
  if (corp.suspended) return false;
  return corp.caretakerCeo != null && corp.ceoVacant === true;
}

/**
 * Install caretakers on every eligible vacant corp whose country is at autonomy
 * v2+. Mutates the in-memory `lookups` corp docs so the same-turn vacant/inactive
 * sheds and `processSectors` see the corp as CEO'd (not shedding), and the
 * DB-querying `processNppCorporationDecisions` picks it up this same turn.
 */
export async function installCaretakersForVacantCorps(
  db: Db,
  lookups: CorporationLookups,
  args: { turn: number; now: Date }
): Promise<{ installed: number }> {
  const { turn, now } = args;
  const candidates = lookups.corporations.filter(
    (corp) => isEligibleForAutoCaretaker(corp) || isStrandedCaretaker(corp)
  );
  if (candidates.length === 0) return { installed: 0 };

  const byCountry = new Map<Corporation["countryId"], Corporation[]>();
  for (const corp of candidates) {
    const arr = byCountry.get(corp.countryId) ?? [];
    arr.push(corp);
    byCountry.set(corp.countryId, arr);
  }

  let installed = 0;
  for (const [countryId, corps] of byCountry) {
    if (!(await nppAutonomyAtLeast(db, countryId, "v2"))) continue;

    // NPP engine 6: at v6 each pick prefers a good CEO record in the corp's lane.
    const byRecord = await nppAutonomyAtLeast(db, countryId, NPP_ENGINE_6_LEVEL);

    // One free-NPP pool per country; each assignment removes its NPP so we never
    // seat the same NPP twice. When the pool is dry, the rest stay vacant.
    let affiliations = await gatherCaretakerAffiliations(db, countryId, {
      withTrackRecords: byRecord,
    });
    for (const corp of corps) {
      const nppId = pickCaretakerNpp(
        affiliations,
        undefined,
        byRecord ? corporationLane(corp) : undefined
      );
      if (!nppId) break;

      const stranded = isStrandedCaretaker(corp);
      const prevCeoId = corp.ceoId;
      const prevUserId = corp.userId;
      if (stranded) {
        await reseatStrandedCaretaker(db, { corp, nppId, turn, now });
      } else {
        await installCaretakerForVacantCorp(db, { corp, nppId, turn, now });
      }

      // Reflect the install in the snapshot the rest of this turn reads from.
      corp.ceoId = new ObjectId(nppId);
      corp.ceoType = "npp";
      corp.ceoVacant = false;
      corp.ceoSalary = 0;
      if (!stranded && hasHumanOwner(prevUserId)) {
        corp.caretakerCeo = {
          ...(prevCeoId != null ? { underlyingCharacterId: prevCeoId } : {}),
          underlyingUserId: prevUserId,
          appointedTurn: turn,
          appointmentSource: "vacancy",
          mandate: "active",
        };
      }

      affiliations = affiliations.map((a) => ({
        ...a,
        freeNpps: a.freeNpps.filter((n) => n.id !== nppId),
      }));
      installed++;
    }
  }

  return { installed };
}
