/**
 * NPC Russian governments can introduce separate constitutional bills after their
 * decision dates. processRussianConstitutionalNpcProposals leaves player-held
 * government or parliamentary choices to players and never retries rejected bills.
 * Each bill carries the premier's party, so deputies vote on a party line instead
 * of abstaining on a bill with no provisions.
 */
import type { Db } from "mongodb";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import type { NPP } from "@/lib/db/types/npp";
import { getGovernmentFormationsCollection } from "@/lib/db/collections/governmentFormation";
import { loadRuntimeCountryOffices } from "@/lib/countries/runtimeOffices";
import {
  loadRussianConstitutionalDecisions,
  openRussianConstitutionalProposal,
  type RussianConstitutionalCalendar,
} from "./constitutionalProposals";
import {
  loadRussianCouncilFormationDecisions,
  openRussianCouncilFormationProposal,
} from "./councilFormationProposals";

import {
  loadRussianDuma1995Decisions,
  openRussianDuma1995Proposal,
} from "./dumaElectoralProposals1995";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { nppsCollection } from "@/lib/db/repositories/npps";

export async function processRussianConstitutionalNpcProposals(
  db: Db,
  game: RussianConstitutionalCalendar,
  turn: number,
  now: Date
): Promise<number> {
  if (game.preset !== "1991-default") return 0;
  const decisions = [
    ...(await loadRussianConstitutionalDecisions(db, game, turn)),
    ...(await loadRussianCouncilFormationDecisions(db, game, turn)),
    ...(await loadRussianDuma1995Decisions(db, game, turn)),
  ];
  const pending = decisions.filter((decision) => decision.available && !decision.proposal);
  if (!pending.length) return 0;
  const government = await getGovernmentFormationsCollection(db).findOne(
    { _id: "RU" },
    { projection: { status: 1, pmCharacterId: 1, pmNppId: 1 } }
  );
  if (government?.status !== "formed" || government.pmCharacterId || !government.pmNppId) return 0;
  const leader = await nppsCollection(db).findOne(
    { _id: government.pmNppId },
    { projection: { party: 1 } }
  );
  const sponsorParty = typeof leader?.party === "string" ? leader.party : undefined;
  if (!sponsorParty) return 0;
  const offices = await loadRuntimeCountryOffices(db, "RU", "1991-default");
  const officials = await electedOfficialsCollection(db)
    .find(
      { countryId: "RU", officeType: { $in: offices.jointSittingOfficeTypes } },
      { projection: { characterId: 1, nppId: 1, officeType: 1, party: 1 } }
    )
    .toArray();
  if (
    officials.some((official) => official.characterId) ||
    !officials.some((official) => official.nppId && official.officeType === offices.lowerOfficeType)
  )
    return 0;
  let opened = 0;
  for (const decision of pending) {
    if (decision.kind === "regionalHeads" || decision.kind === "regionalDelegates")
      await openRussianCouncilFormationProposal({
        db,
        game,
        turn,
        now,
        mode: decision.kind,
        sponsor: null,
        sponsorParty,
      });
    else if (decision.kind === "law1995")
      await openRussianDuma1995Proposal({ db, game, turn, now, sponsor: null, sponsorParty });
    else
      await openRussianConstitutionalProposal({
        db,
        game,
        turn,
        now,
        kind: decision.kind,
        sponsor: null,
        sponsorParty,
      });
    opened += 1;
  }
  return opened;
}
