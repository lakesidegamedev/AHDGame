import type { ObjectId } from "mongodb";

export const NOTIFICATION_TYPES = [
  "welcome",
  "player_survey",
  "primary_win",
  "primary_loss",
  "general_win",
  "general_loss",
  /** Invited to join a presidential slate as running mate; must accept or decline. */
  "running_mate_invite",
  "impeachment_filed",
  "impeachment_convicted",
  "player_attack",
  "player_support",
  "system",
  "leadership_elected",
  "leadership_lost",
  "leadership_appointed",
  /** Named Commanding General of a military command by the defence seat. */
  "command_appointed",
  /** A mutual-defence treaty took this country into a war it did not declare. */
  "treaty_defence_invoked",
  "leadership_removed",
  "leadership_candidacy",
  "leadership_election_opened",
  "national_leadership_elected",
  "national_leadership_lost",
  "national_leadership_appointed",
  "national_leadership_removed",
  /** A committee vote to remove the recipient from a party office has opened. */
  "office_removal_vote_opened",
  "national_leadership_candidacy",
  "national_leadership_election_opened",
  "committee_election_opened",
  "committee_elected",
  "committee_lost",
  "committee_removed",
  "committee_candidacy",
  "committee_leadership_vote_eligible",
  "bill_vote_open",
  "bill_passed_chamber",
  "crisis",
  /** A crisis in your home state ended. Informational, never pushed. */
  "crisis_resolved",
  "bill_failed_chamber",
  "bill_enrolled",
  "bill_signed",
  "bill_vetoed",
  "feedback_status_changed",
  "new_feedback",
  "new_player_suggestion",
  "player_suggestion_status_changed",
  "player_suggestion_new_comment",
  "player_suggestion_merged",
  "new_post",
  "turn_advance",
  "resource_income",
  "election_opened",
  "ceo_vote_offer",
  "ceo_resigned",
  "ceo_elected",
  "ceo_ousted",
  "corp_sector_sold",
  "corp_sector_attacked",
  "corp_nationalization_notice",
  /** A host government suspended or revoked this company's licence. */
  "corp_licence_action",
  "corp_nationalization_cancelled",
  "corp_nationalization_risk",
  "corp_privatization_offered",
  "corp_privatization_resolved",
  "corp_sba_available",
  "corp_credit_rating_change",
  "corp_bond_due_soon",
  "corp_bond_repaid",
  "corp_bond_auto_refinanced",
  "corp_bond_auto_restructured",
  "cb_auction_shortfall",
  "corp_inactive_ceo_share_release_warning",
  "wire_received",
  "coalition_invite_received",
  "coalition_invite_accepted",
  "coalition_invite_declined",
  "coalition_join_request",
  "coalition_join_accepted",
  "coalition_join_declined",
  "coalition_kicked",
  "coalition_disband_vote_started",
  "coalition_disbanded",
  "coalition_chair_transferred",
  "share_listing_offer_received",
  "share_offer_accepted",
  "share_offer_expired",
  "corp_hostile_takeover_available",
  "party_whip_issued",
  "party_kicked",
  "party_unbanned",
  "party_expel_vote_opened",
  "party_join_request",
  "party_join_accepted",
  "party_join_declined",
  "caucus_chair_election_opened",
  "caucus_chair_elected",
  "caucus_chair_lost",
  "caucus_chair_removed",
  "rd_breakthrough",
  "wiki_submission_pending",
  "wiki_submission_approved",
  "wiki_submission_rejected",
  "supporter_request_pending",
  "supporter_request_approved",
  "supporter_request_rejected",
  "corp_vote_opened",
  "corp_vote_reminder",
  "corp_vote_passed",
  "corp_vote_failed",
  "corp_vote_cancelled",
  "charter_invited",
  "charter_replacement_needed",
  "charter_ratified",
  "share_invite_received",
  "share_invite_cancelled",
  "share_invite_declined",
  "share_invite_accepted",
  "player_event",
  "player_event_resolved",
  "extraction_capacity_bound",
  "union_leader_offer",
  /** An employer attempted to bust the union organizing one of its sectors. */
  "union_busting_attempted",
  /** A bargaining dispute ran its full course and lapsed unresolved. */
  "bargaining_dispute_lapsed",
  /** An overtime ban ended because the union treasury could not cover its upkeep. */
  "overtime_ban_defunded",
  /** Organizers are voting on a settlement the union president moved to accept. */
  "bargaining_ratification_open",
  /** A settlement ratification vote closed, whichever way it went. */
  "bargaining_ratification_closed",
  "world_event_offered",
  "world_event_resolved",
  // Resource prospecting + extraction contracts
  "prospect_succeeded",
  "prospect_failed",
  "contract_offered",
  "government_contract_awarded",
  "government_contract_opened",
  "contract_royalty_missed",
  "contract_defaulted",
  "contract_expired",
  // Merger review (C3)
  "merger_review_opened",
  "merger_review_decided",
  "merger_remedy_overdue",
  // Subsidiary Limits / Foreign Investment Act enforcement
  "antitrust_divestiture_ordered",
  "antitrust_divestiture_executed",
  // Funded-market cutover: losing sectors the owner may mothball or convert
  "market_transition_review",
  "transfer_pricing_assessed",
  /** A supply agreement charged its supplier shortfall damages this turn. */
  "corp_supply_agreement_damages",
  /** A supply agreement needs the CEO's response to a new offer or counter. */
  "corp_supply_agreement_offer",
  /** A supply agreement was accepted, taken from the board, cancelled, or expired. */
  "corp_supply_agreement_update",
  /** Autopilot found a move worth making that it leaves to the owner. */
  "corp_autopilot_advisory",
  /** A product in development needs the CEO to answer a decision. */
  "corp_product_event",
  /** A product finished development as a hit or a flop. */
  "corp_product_result",
  "bank_supervision_breach",
  "bank_supervision_cleared",
  // Defence procurement: a government offering one of this corp's plants an order.
  "defence_contract_offered",
  "defence_contract_cancelled",
  // Ask (ask.lakesidegames.net): quality credits and watch alerts pushed by
  // the Ask service through /api/webhooks/ask-notification.
  "ask_refund",
  "ask_correction",
  "ask_watch",
  "board_vote_opened",
  "board_election_opened",
  "board_election_resolved",
  "board_recall_resolved",
  "board_chair_elected",
  "board_agenda_resolved",
  "shareholder_proposal_resolved",
] as const;

export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export interface Notification {
  _id: ObjectId;
  userId: ObjectId;
  type: NotificationType;
  title: string;
  message: string;
  read: boolean;
  metadata?: Record<string, unknown>;
  /** Set when the player archives a notification from the inbox. */
  archivedAt?: Date;
  /** Set when the player snoozes a single notification; hidden until this time. */
  snoozedUntil?: Date;
  createdAt: Date;
}

export interface NotificationSnoozedEntry {
  type: NotificationType;
  until: Date;
}

export interface NotificationPreferences {
  /** Silence direct-message badges; delivery and inbox access stay available. Defaults to false. */
  muteMail?: boolean;
  mutePageAlerts?: boolean;
  mutedTypes?: NotificationType[];
  snoozedTypes?: NotificationSnoozedEntry[];
}
