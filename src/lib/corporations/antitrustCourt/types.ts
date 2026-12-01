import type { ObjectId } from "mongodb";
import type { CourtVote } from "./rules/vote";

export interface AntitrustCourtCase {
  _id: ObjectId;
  respondentId: ObjectId;
  respondentName: string;
  targetId: ObjectId;
  targetName: string;
  filedByCharacterId: ObjectId;
  openedTurn: number;
  decideByTurn: number;
  status: "pending" | "dismissed" | "ordered";
  votes: Record<string, { characterId: ObjectId; tenureId: string; vote: CourtVote }>;
  createdAt: Date;
  updatedAt: Date;
}
