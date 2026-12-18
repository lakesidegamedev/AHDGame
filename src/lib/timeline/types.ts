import type { Db, ObjectId } from "mongodb";
import type { CountryId } from "@/lib/constants/countriesCore";
import type { DueSoonContext } from "@/lib/sidebarWidgets/dueSoon/types";

export type TimelineCategory = "politics" | "markets" | "construction" | "government";

export type TimelineRole = "personal" | "office" | "corporation";

export type TimelineStatus =
  "action_required" | "in_progress" | "waiting" | "stalled" | "completed";

export type TimelineTimingKind =
  | "due_turn"
  | "closing_at"
  | "estimated_finish"
  | "earliest_finish"
  | "waiting_market"
  | "completed_turn";

export interface TimelineProgress {
  completed: number;
  total: number;
  unit: string;
  summary: string;
}

export interface TimelineItem {
  id: string;
  category: TimelineCategory;
  role: TimelineRole;
  ownerLabel: string;
  corporationId?: string;
  corporationName?: string;
  title: string;
  subtitle?: string;
  status: TimelineStatus;
  actionRequired: boolean;
  timingKind: TimelineTimingKind;
  milestoneLabel: string;
  dueTurn: number | null;
  dueAt: string | null;
  completedTurn?: number | null;
  progress?: TimelineProgress | null;
  warningNote?: string | null;
  href: string;
}

export interface TimelineCorporationOption {
  id: string;
  name: string;
}

export interface TimelineCounts {
  total: number;
  actionRequired: number;
  inProgress: number;
  waiting: number;
  stalled: number;
  completed: number;
}

export interface PlayerTimelineResponse {
  currentTurn: number;
  asOf: string;
  counts: TimelineCounts;
  corporations: TimelineCorporationOption[];
  items: TimelineItem[];
}

export interface TimelineOwnedCorporation {
  _id: ObjectId;
  sequentialId?: number;
  name: string;
  countryId?: CountryId | null;
  pendingShareIssuance?: {
    remainingShares: number;
    requestedShares: number;
    source: "direct" | "vote" | "ipo" | "founding_ipo";
    issuedUpfront?: boolean;
    createdAtTurn: number;
    initialPriceLocal: number;
  };
}

export interface TimelineOfficeAssignment {
  countryId: CountryId;
  positionId: string;
  acting?: boolean;
}

export interface TimelineContext {
  db: Db;
  characterId: ObjectId;
  characterName: string;
  charKey: string;
  countryId: CountryId | null;
  currentTurn: number;
  preset: string | undefined;
  now: Date;
  dueSoonCtx: DueSoonContext;
  ceoCorporations: TimelineOwnedCorporation[];
  cabinetOffices: TimelineOfficeAssignment[];
}

export type TimelineSource = (ctx: TimelineContext) => Promise<TimelineItem[]>;
