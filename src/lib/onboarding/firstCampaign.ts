/** First-campaign chain: pure derivation plus a read-only loader. */
import type { Db, ObjectId } from "mongodb";
import type { Character } from "@/lib/db/types";
import { actionLogsCollection } from "@/lib/db/repositories/actionLogs";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import { electionsCollection } from "@/lib/db/repositories/elections";

export const FIRST_CAMPAIGN_DAYS = 30;
export const FIRST_CAMPAIGN_CAMPAIGN_GOAL = 3;

export interface FirstCampaignSignals {
  hasFiled: boolean;
  campaigns: number;
  fundraisers: number;
  advertisements: number;
  electionCompleted: boolean;
  won: boolean;
}

export interface FirstCampaignStep {
  id: "file" | "campaign" | "fundraise" | "advertise" | "election" | "win";
  title: string;
  body: string;
  href: string;
  done: boolean;
  optional?: boolean;
}

export interface FirstCampaignChain {
  steps: FirstCampaignStep[];
  completed: number;
  total: number;
  allComplete: boolean;
}

export function buildFirstCampaignChain(signals: FirstCampaignSignals): FirstCampaignChain {
  const steps: FirstCampaignStep[] = [
    {
      id: "file",
      title: "File for a race",
      body: "Pick a race in your home region and enter it. Everything else in this chain follows from that.",
      href: "/elections",
      done: signals.hasFiled,
    },
    {
      id: "campaign",
      title: `Campaign ${FIRST_CAMPAIGN_CAMPAIGN_GOAL} times`,
      body: "Campaign actions build Political Influence, the stat every fundraiser and party prefers to see.",
      href: "/actions",
      done: signals.campaigns >= FIRST_CAMPAIGN_CAMPAIGN_GOAL,
    },
    {
      id: "fundraise",
      title: "Run a fundraiser",
      body: "A race costs money. One fundraiser gets your campaign account off zero.",
      href: "/actions",
      done: signals.fundraisers >= 1,
    },
    {
      id: "advertise",
      title: "Run an advertisement",
      body: "Advertising lifts your name recognition with the voters who actually turn out.",
      href: "/actions",
      done: signals.advertisements >= 1,
    },
    {
      id: "election",
      title: "See your race through",
      body: "Stay in until the result is called. Win or lose, this is the turn that makes the run real.",
      href: "/elections",
      done: signals.electionCompleted,
    },
    {
      id: "win",
      title: "Win the seat",
      body: "The last step. Once you hold office, the full action list and the legislature open up.",
      href: "/elections",
      done: signals.won,
      optional: true,
    },
  ];
  const required = steps.filter((s) => !s.optional);
  const completed = required.filter((s) => s.done).length;
  return {
    steps,
    completed,
    total: required.length,
    allComplete: completed === required.length,
  };
}

interface CandidacyRow {
  electionId: ObjectId;
}

type CampaignCharacter = Pick<Character, "_id" | "createdAt" | "careerHistory">;

/**
 * Load the chain for a character still inside its first thirty days. Returns
 * null once every required step is done, or for a character past the window.
 * Read-only: progress comes from existing action, candidacy and career rows.
 */
export async function loadFirstCampaignChain(
  db: Db,
  character: CampaignCharacter,
  now: Date = new Date()
): Promise<FirstCampaignChain | null> {
  const created = character.createdAt instanceof Date ? character.createdAt.getTime() : NaN;
  if (!Number.isFinite(created) || now.getTime() - created > FIRST_CAMPAIGN_DAYS * 86_400_000) {
    return null;
  }

  const [candidacies, campaigns, fundraisers, advertisements] = await Promise.all([
    electionCandidatesCollection<CandidacyRow>(db)
      .find({ characterId: character._id }, { projection: { electionId: 1 } })
      .limit(20)
      .toArray(),
    actionLogsCollection(db).countDocuments(
      { characterId: character._id, actionType: "campaign" },
      { limit: FIRST_CAMPAIGN_CAMPAIGN_GOAL }
    ),
    actionLogsCollection(db).countDocuments(
      { characterId: character._id, actionType: "fundraise" },
      { limit: 1 }
    ),
    actionLogsCollection(db).countDocuments(
      { characterId: character._id, actionType: "advertise" },
      { limit: 1 }
    ),
  ]);

  const electionIds = candidacies.map((c) => c.electionId);
  const completed =
    electionIds.length > 0
      ? await electionsCollection(db).countDocuments(
          { _id: { $in: electionIds }, status: { $in: ["completed", "resolved"] } },
          { limit: 1 }
        )
      : 0;
  const won = (character.careerHistory ?? []).some((event) => event.type === "elected");

  const chain = buildFirstCampaignChain({
    hasFiled: candidacies.length > 0,
    campaigns,
    fundraisers,
    advertisements,
    electionCompleted: completed > 0,
    won,
  });
  return chain.allComplete ? null : chain;
}
