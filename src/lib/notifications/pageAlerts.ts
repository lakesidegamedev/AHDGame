import type { Notification, NotificationType } from "@/lib/db/types/notifications";
import { ACTION_TYPES } from "@/lib/inbox/priority";
import { resolveSourceLink } from "@/lib/inbox/sourceLink";
import {
  executiveUrl,
  legislatureUrl,
  partiesUrl,
  partyUrl,
  regionLegislatureUrl,
} from "@/lib/urls";

export const PAGE_ALERT_TYPES = new Set<NotificationType>([
  ...ACTION_TYPES,
  "bill_enrolled",
  "corp_sector_attacked",
  "crisis",
  "world_event_offered",
  "party_join_request",
  "party_expel_vote_opened",
  "office_removal_vote_opened",
  "coalition_disband_vote_started",
  "corp_bond_due_soon",
  "corp_product_event",
  "corp_autopilot_advisory",
  "contract_offered",
  "government_contract_opened",
  "defence_contract_offered",
  "corp_nationalization_notice",
  "corp_licence_action",
  "union_leader_offer",
  "bargaining_ratification_open",
  "system",
]);

export interface PageAlert {
  createdAt?: string;
  id: string;
  type: NotificationType;
  title: string;
  message: string;
  href: string;
  page: string;
}

interface AlertContext {
  country: string;
  party?: string | null;
  corporation?: { id: string; pathId: string };
}

function localHref(value: unknown): string | undefined {
  if (typeof value !== "string" || !/^\/[a-z\d]/i.test(value) || /[\\\s]/.test(value)) return;
  return value;
}

function segment(value: unknown): string | undefined {
  return typeof value === "number" || (typeof value === "string" && /^[\w-]+$/.test(value))
    ? String(value)
    : undefined;
}

export function pageAlertDestination(
  { type, metadata, title }: Pick<Notification, "type" | "metadata"> & { title?: string },
  context: AlertContext
): Pick<PageAlert, "page" | "href"> | null {
  if (!PAGE_ALERT_TYPES.has(type)) return null;
  const m = metadata ?? {};
  const country = segment(m.countryId) ?? context.country;
  const source =
    localHref(resolveSourceLink(type, { countryId: country, ...m })?.href) ?? localHref(m.href);
  const target = (page: string, href = source ?? page) => ({ page, href });
  const state = segment(m.stateId);
  const legislature = state ? regionLegislatureUrl(country, state) : legislatureUrl(country);
  switch (type) {
    case "system":
      if (m.type === "presidential_sponsorship_requested")
        return target(legislatureUrl(country), legislatureUrl(country) + "?tab=bills");
      if (m.type === "executive_announcement" || m.type === "cabinet_choice_offered")
        return target(executiveUrl(country));
      if (m.type === "central_bank_chair_pending" && source) return target("/banking");
      if (state && m.billId) return target(legislature);
      return null;
    case "bill_vote_open":
    case "party_whip_issued":
      return target(legislature);
    case "bill_enrolled":
      return m.action === "sign_or_veto" || title === "Bill Awaiting Your Signature"
        ? target(executiveUrl(country))
        : null;
    case "crisis":
      return target("/world/crises");
    case "running_mate_invite":
    case "election_opened":
      return target("/campaign-manager");
    case "party_expel_vote_opened":
    case "office_removal_vote_opened":
      return target(context.party ? partyUrl(country, context.party) : partiesUrl(country));
    case "coalition_join_request":
    case "coalition_invite_received":
    case "coalition_disband_vote_started":
      return target(partiesUrl(country));
    case "caucus_chair_election_opened":
    case "national_leadership_election_opened":
    case "leadership_election_opened":
    case "committee_election_opened":
    case "committee_leadership_vote_eligible":
    case "party_join_request": {
      const party = segment(m.partyId) ?? context.party;
      const page = source ?? (party ? partyUrl(country, party) : partiesUrl(country));
      return target(page.split(/[?#]/)[0], page);
    }
    case "bargaining_ratification_open":
    case "union_leader_offer": {
      const union = segment(m.unionId);
      return union ? target(`/unions/${union}`) : null;
    }
  }

  const corp = context.corporation;
  const corporationId = segment(
    m.defenderCorporationId ?? m.issuerPathId ?? m.corporationSequentialId ?? m.corporationId
  );
  if (
    type === "corp_sector_attacked" &&
    corporationId &&
    corp?.id !== corporationId &&
    corp?.pathId !== corporationId
  )
    return null;
  const pathId = corporationId === corp?.id ? corp?.pathId : corporationId;
  const fallbackCorp =
    type === "corp_sector_attacked" ||
    type === "contract_offered" ||
    type === "defence_contract_offered";
  const company = pathId ?? (fallbackCorp ? corp?.pathId : undefined);
  if (company) return target(`/corporation/${company}`);
  if (!source) return null;
  return target(source.split(/[?#]/)[0]);
}
