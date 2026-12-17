import { sbaCreditUrl } from "@/lib/banking/sbaLinks";
import type { NotificationType } from "@/lib/db/types/notifications";
import { regionUrl, regionPartyUrl, partyUrl, centralBankUrl } from "@/lib/urls";
import { getRepresentativeCentralBankCountry } from "@/lib/centralBank/intorgRepresentative";
import { campaignManagerHref } from "@/lib/campaignManager/links";

export type InboxSource = { label: string; hint?: string; href: string };

const asString = (v: unknown): string | undefined =>
  typeof v === "string" && v.length > 0 ? v : undefined;

const asNumber = (v: unknown): number | undefined => (typeof v === "number" ? v : undefined);

/**
 * Resolves the primary deep-link for a notification, mirroring the exact
 * metadata-key → route mapping in NotificationCard.tsx.
 *
 * The card can show multiple links for one notification (e.g. both a bond
 * link and a corporation link for corp_bond_due_soon). This function returns
 * the single most-specific link so callers can use it without duplicating
 * the mapping logic.
 */
export function resolveSourceLink(
  type: NotificationType,
  metadata: Record<string, unknown> | undefined
): InboxSource | null {
  const m = metadata ?? {};
  if (type === "player_survey") {
    return {
      label: "Open player survey",
      hint: "Share your feedback on the current iteration.",
      href: "/survey",
    };
  }
  if (type === "government_contract_opened" && asString(m.countryId) && asString(m.tenderId))
    return {
      label: "View contract and bid",
      href:
        "/country/" +
        encodeURIComponent(String(m.countryId).toLowerCase()) +
        "/government-contracts?tab=active&type=" +
        (m.contractType === "defence" ? "defence" : "extraction") +
        "&tender=" +
        encodeURIComponent(String(m.tenderId)),
    };
  if (type === "government_contract_awarded" && asString(m.countryId))
    return {
      label: "View government contract",
      href:
        "/country/" +
        encodeURIComponent(String(m.countryId).toLowerCase()) +
        "/government-contracts?tab=awarded",
    };

  if (type === "corp_sector_attacked") {
    const defender = asString(m.defenderCorporationId);
    const sector = asString(m.sectorId);
    if (defender && sector) {
      return {
        label: "Review affected sector",
        href: `/corporation/${encodeURIComponent(defender)}/sector/${encodeURIComponent(sector)}`,
      };
    }
    const country = asString(m.countryId);
    const state = asString(m.stateId);
    if (country && state) {
      return { label: "View regional economy", href: `${regionUrl(country, state)}?tab=economy` };
    }
  }

  if (
    type === "leadership_election_opened" ||
    type === "national_leadership_election_opened" ||
    type === "committee_election_opened" ||
    type === "committee_leadership_vote_eligible" ||
    type === "caucus_chair_election_opened"
  ) {
    const country = asString(m.countryId);
    const state = asString(m.stateId);
    const party = asString(m.partyId) ?? asNumber(m.partyId);
    if (country && party !== undefined) {
      return state
        ? { label: "Open state party", href: regionPartyUrl(country, state, party) }
        : { label: "Open party", href: partyUrl(country, party) };
    }
  }

  if (type === "party_kicked" || type === "party_unbanned" || type === "party_expel_vote_opened") {
    const country = asString(m.countryId);
    const party = asString(m.partyId) ?? asNumber(m.partyId);
    if (country && party !== undefined) {
      const base = partyUrl(country, party);
      return type === "party_expel_vote_opened"
        ? { label: "View committee vote", href: `${base}?tab=committee` }
        : { label: "Open party", href: base };
    }
  }

  // ── Election ──────────────────────────────────────────────────────────────
  const electionId = asString(m.electionId);
  if (type === "running_mate_invite" && electionId) {
    return { label: "Answer invitation", href: `/elections/${encodeURIComponent(electionId)}` };
  }
  if (electionId) {
    return { label: "View election", href: campaignManagerHref({ race: electionId }) };
  }

  // ── Bill (direct billId or whip-issued targetId) ──────────────────────────
  const billId = asString(m.billId);
  const whipBillId =
    type === "party_whip_issued" && m.targetType === "bill" ? asString(m.targetId) : undefined;
  const effectiveBillId = billId ?? whipBillId;
  if (effectiveBillId) {
    // State (sub-national) bills carry a stateId in their notification metadata
    // and live under the region legislature — routing them to /congress/bills
    // (national) yields "bill not found". National bills have no stateId.
    const stateId = asString(m.stateId);
    if (stateId) {
      const country = (asString(m.countryId) ?? "US").toLowerCase();
      return {
        label: "View bill",
        href: `${regionUrl(country, stateId.toLowerCase())}/legislature/bills/${effectiveBillId}`,
      };
    }
    return { label: "View bill", href: `/congress/bills/${effectiveBillId}` };
  }

  // ── Coalition ─────────────────────────────────────────────────────────────
  const coalitionSeqId = asNumber(m.coalitionSequentialId);
  const coalitionCountry = asString(m.countryId);
  if (coalitionSeqId != null && coalitionCountry) {
    return {
      label: "View coalition",
      href: `/country/${coalitionCountry.toLowerCase()}/parties/coalition/${coalitionSeqId}`,
    };
  }

  // ── Charter ───────────────────────────────────────────────────────────────
  const charterTypes: NotificationType[] = [
    "charter_invited",
    "charter_replacement_needed",
    "charter_ratified",
  ];
  const charterId = charterTypes.includes(type) ? asString(m.charterId) : undefined;

  if (charterId) {
    const label =
      type === "charter_invited"
        ? "Open charter to sign"
        : type === "charter_replacement_needed"
          ? "Open charter to replace founder"
          : "View charter";
    return { label, href: `/charters/${charterId}` };
  }

  // charter_ratified also shows a party link after the charter link; return
  // it if there's no charterId but there are countryId + partyId.
  if (
    type === "charter_ratified" &&
    typeof m.countryId === "string" &&
    typeof m.partyId === "string"
  ) {
    return {
      label: "Open party",
      href: `/country/${(m.countryId as string).toLowerCase()}/parties/${m.partyId as string}`,
    };
  }

  // ── Central bank chair pending ────────────────────────────────────────────
  if (m.type === "central_bank_chair_pending") {
    const intorgId = asString(m.intorgId);
    const countryIdCb = asString(m.countryId);
    if (intorgId) {
      const representative = getRepresentativeCentralBankCountry(intorgId.toUpperCase());
      return {
        label: "Accept or decline",
        href: representative
          ? centralBankUrl(representative)
          : `/intorg/${intorgId.toLowerCase()}/central-bank`,
      };
    }
    if (countryIdCb) {
      return {
        label: "Accept or decline",
        href: centralBankUrl(countryIdCb),
      };
    }
  }

  if (m.type === "central_bank_pricing_change") {
    return { label: "Open banking & credit", href: "/banking" };
  }

  // ── Feedback (admin) ──────────────────────────────────────────────────────
  if (
    (type === "feedback_status_changed" || type === "new_feedback") &&
    typeof m.issueNumber === "number"
  ) {
    const issueNumber = m.issueNumber as number;
    const label =
      type === "feedback_status_changed" ? `View issue #${issueNumber}` : `View #${issueNumber}`;
    return { label, href: "/control/support/suggestions" };
  }

  // ── Player suggestion (admin view) ────────────────────────────────────────
  if (type === "new_player_suggestion" && typeof m.suggestionIssueNumber === "number") {
    const sn = m.suggestionIssueNumber as number;
    return {
      label: `Review S#${sn}`,
      href: `/control/support/suggestions?issue=${sn}`,
    };
  }

  // ── Player suggestion status changed (player view) ────────────────────────
  if (type === "player_suggestion_status_changed" && typeof m.suggestionIssueNumber === "number") {
    const sn = m.suggestionIssueNumber as number;
    return { label: `View S#${sn}`, href: `/feedback/${sn}` };
  }

  // ── News post ─────────────────────────────────────────────────────────────
  if (type === "new_post" && typeof m.authorCharacterId === "string") {
    const postId = asString(m.postId);
    if (postId) {
      return { label: "View post", href: `/news/post/${postId}` };
    }
    return {
      label: "See posts",
      href: `/news?author=${m.authorCharacterId as string}`,
    };
  }

  // ── Player event ──────────────────────────────────────────────────────────
  if (type === "player_event" || type === "player_event_resolved") {
    return { label: "View event", href: "/actions#event-card" };
  }

  // ── World event (country-scope) ─────────────────────────────────────────
  if (type === "world_event_offered" || type === "world_event_resolved") {
    return { label: "View event", href: "/actions#event-card" };
  }

  // ── Corp bond ─────────────────────────────────────────────────────────────
  if (type === "corp_bond_due_soon" || type === "corp_bond_repaid") {
    const bondId = asString(m.bondId);
    if (bondId) {
      return { label: "View bond", href: `/bond/${bondId}` };
    }
    const corpSeqId = asNumber(m.corporationSequentialId);
    if (corpSeqId != null) {
      return { label: "Corporation", href: `/corporation/${corpSeqId}` };
    }
  }

  if (type === "rd_breakthrough") {
    const corporationId = asString(m.corporationId);
    const sectorId = asString(m.sectorId);
    if (corporationId && sectorId) {
      return {
        label: "View improved site",
        href: `/corporation/${encodeURIComponent(corporationId)}/sector/${encodeURIComponent(sectorId)}`,
      };
    }
  }

  if (type === "corp_autopilot_advisory") {
    const corporationId = asString(m.corporationId);
    if (corporationId) {
      return { label: "Review autopilot", href: `/corporation/${corporationId}#autopilot` };
    }
  }

  // ── Supply agreement negotiation ─────────────────────────────────────────
  if (type === "corp_supply_agreement_offer" || type === "corp_supply_agreement_update") {
    const corporationId = asString(m.corporationId);
    if (corporationId) {
      return {
        label:
          type === "corp_supply_agreement_offer" ? "Review supply offer" : "View supply agreement",
        href: `/corporation/${corporationId}?tab=commodities#supply-agreements`,
      };
    }
  }

  // ── Product ventures ─────────────────────────────────────────────────────
  if (type === "corp_product_event" || type === "corp_product_result") {
    const corporationId = asString(m.corporationId);
    if (corporationId) {
      return {
        label: type === "corp_product_event" ? "Answer decision" : "View product",
        href: `/corporation/${corporationId}?tab=sectors#product-studio`,
      };
    }
  }

  // ── Ask service ───────────────────────────────────────────────────────────
  // Ask notifications carry a prebuilt href (the Ask site) in metadata.
  if (type.startsWith("ask_")) {
    const href = asString(m.href);
    if (href) return { label: "Open Ask", href };
  }

  // ── Crisis ────────────────────────────────────────────────────────────────
  if (type === "corp_sba_available") {
    const id = asString(m.issuerPathId) ?? asString(m.corporationId);
    if (id) return { label: "Review SBA credit", href: sbaCreditUrl(id) };
  }
  if (type === "corp_credit_rating_change") {
    const corporationId = asString(m.corporationId);
    if (corporationId) {
      return {
        label: "View corporation",
        href: `/corporation/${encodeURIComponent(corporationId)}`,
      };
    }
  }

  if (type === "crisis" || type === "crisis_resolved") {
    const crisisId = asString(m.crisisId);
    if (crisisId) {
      return { label: "View crisis", href: `/world/crises/${crisisId}` };
    }
    // Back-compat: older crisis notifications stored a pre-built href instead.
    const href = asString(m.href);
    if (href) return { label: "View crisis", href };
  }

  return null;
}
