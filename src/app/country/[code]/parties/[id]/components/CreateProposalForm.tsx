"use client";

import { isUkLeadershipDurationCountry } from "@/lib/countries/uk/rules/leadershipDuration";
import { useState } from "react";
import { useTranslations } from "next-intl";
import {
  NATIONAL_ELECTION_MAX_DURATION_TURNS,
  nationalLeadershipDurationMinimum,
} from "@/lib/elections/party/nationalPartyElectionConstants";
import { partyApiUrl } from "@/lib/urls";
import { getPartyRoleLabel } from "@/lib/parties/partyRoleLabels";
import type { PartyLeadershipTitles } from "@/lib/db/types/party";
import type { PartyExpelledMemberView, RemovalLockView } from "@/lib/parties/dto/partyView";
import { MergerNppWarning } from "./MergerNppWarning";
import { apiErrorText } from "@/lib/errors/catalog";
import { parseMoneyAmountInput } from "@/lib/utils/parseMoneyAmountInput";
import { COUNTRY_CURRENCY_MAP } from "@/lib/constants/currencyCodes";
import type { CountryId } from "@/lib/constants/countriesCore";
import { DEFAULT_PARTY_RENAME_ERROR } from "@/lib/parties/rules/defaultIdentity";
import { EXPULSION_REASON_MAX_LENGTH } from "@/lib/parties/rules/memberExpulsion";

type ProposalType =
  | "rename"
  | "positionShift"
  | "merge"
  | "electionMethod"
  | "electionDuration"
  | "interimChairAppointment"
  | "removeOfficeHolder"
  | "expelMember"
  | "unbanMember"
  | "transactionApprovalMode"
  | "fundsApprovalPolicy";

type TransactionApprovalMode = "single" | "double";

type RemoveRole = "chair" | "viceChair" | "treasurer" | "committeeMember" | "campaigner";

interface OfficerOption {
  id: string;
  name: string;
  role: RemoveRole;
  label: string;
}

const ELECTION_METHOD_OPTIONS = [
  {
    value: "party",
    label: "All members (default)",
    description: "All party members vote, one vote each",
  },
  {
    value: "committee",
    label: "Committee-only",
    description: "Only committee members and national leadership vote, one vote each",
  },
  {
    value: "influence",
    label: "Party influence weighted",
    description: "All members vote, but votes are weighted by each voter's party influence",
  },
] as const;

interface ActivePartyOption {
  id: string;
  objectId: string;
  sequentialId: number;
  name: string;
  abbreviation: string;
}

export function CreateProposalForm({
  country,
  partyId,
  countryCode,
  characterId = null,
  isChair,
  isDefaultParty = false,
  currentTransactionApprovalMode,
  currencyCode,
  removalLocks = [],
  interimChairOpportunity = null,
  onCreated,
}: {
  country: string;
  partyId: string;
  countryCode: string;
  characterId?: string | null;
  isChair: boolean;
  isDefaultParty?: boolean;
  currentTransactionApprovalMode: TransactionApprovalMode;
  currencyCode?: string;
  removalLocks?: RemovalLockView[];
  interimChairOpportunity?: {
    vacancyId: string;
    electionId: string;
    candidates: { id: string; name: string }[];
  } | null;
  onCreated: () => void;
}) {
  const tExpel = useTranslations("parties.expulsion");
  const t = useTranslations("parties.leadershipDuration");
  const minimumDuration = nationalLeadershipDurationMinimum(countryCode);
  const lockFor = (o: OfficerOption) =>
    removalLocks.find((l) => l.characterId === o.id && l.role === o.role);
  const [open, setOpen] = useState(false);
  const [type, setType] = useState<ProposalType>(isDefaultParty ? "positionShift" : "rename");
  const [newName, setNewName] = useState("");
  const [newAbbreviation, setNewAbbreviation] = useState("");
  const [axis, setAxis] = useState<"economic" | "social">("economic");
  const [direction, setDirection] = useState<1 | -1>(1);
  const [targetPartyId, setTargetPartyId] = useState("");
  const [parties, setParties] = useState<ActivePartyOption[]>([]);
  const [loadingParties, setLoadingParties] = useState(false);
  const [electionMethod, setElectionMethod] = useState<"party" | "committee" | "influence">(
    "party"
  );
  const [electionDurationTurns, setElectionDurationTurns] = useState(168);
  const [officers, setOfficers] = useState<OfficerOption[]>([]);
  const [expellableMembers, setExpellableMembers] = useState<{ id: string; name: string }[]>([]);
  const [bannedMembers, setBannedMembers] = useState<PartyExpelledMemberView[]>([]);
  const [rosterLoaded, setRosterLoaded] = useState(false);
  const [loadingOfficers, setLoadingOfficers] = useState(false);
  const [removeOfficerId, setRemoveOfficerId] = useState<string>("");
  const [expelMemberId, setExpelMemberId] = useState<string>("");
  const [expelReason, setExpelReason] = useState<string>("");
  const [unbanMemberId, setUnbanMemberId] = useState<string>("");
  // For transactionApprovalMode: default the selection to the OPPOSITE of
  // whatever the party is currently in (since no-op proposals are
  // server-side rejected).
  const [txnMode, setTxnMode] = useState<TransactionApprovalMode>(
    currentTransactionApprovalMode === "double" ? "single" : "double"
  );
  const [fundScope, setFundScope] = useState<"request" | "send">("request");
  const [fundEnabled, setFundEnabled] = useState(true);
  const [fundLimit, setFundLimit] = useState("");
  const [fundMethod, setFundMethod] = useState<
    "committee_vote" | "leadership" | "leadership_or_committee" | "leadership_or_vote"
  >("leadership");
  const [submitting, setSubmitting] = useState(false);
  const [msg, setMsg] = useState("");

  const fetchParties = async () => {
    if (parties.length > 0) return;
    setLoadingParties(true);
    try {
      const res = await fetch(`/api/country/${countryCode}/parties`);
      if (res.ok) {
        const data = await res.json();
        setParties(
          (data.parties ?? []).filter((p: ActivePartyOption) => String(p.sequentialId) !== partyId)
        );
      }
    } catch {
      setMsg("Could not load the party list. Check your connection and try again.");
    } finally {
      setLoadingParties(false);
    }
  };

  const fetchPartyRoster = async () => {
    if (rosterLoaded) return;
    setLoadingOfficers(true);
    try {
      const res = await fetch(`${partyApiUrl(country, partyId)}`);
      if (res.ok) {
        type LeaderInfo = { id: string; name: string } | null;
        type Member = { id: string; name: string; isNPP?: boolean };
        const data = (await res.json()) as {
          chair?: LeaderInfo;
          viceChair?: LeaderInfo;
          treasurer?: LeaderInfo;
          members?: Member[];
          committeeIds?: string[];
          campaigners?: { id: string; name: string }[];
          leadershipTitles?: PartyLeadershipTitles;
          expelledMembers?: PartyExpelledMemberView[];
        };
        const opts: OfficerOption[] = [];
        if (data.chair?.id) {
          opts.push({
            id: data.chair.id,
            name: data.chair.name,
            role: "chair",
            label: `${getPartyRoleLabel(countryCode, "chair", data.leadershipTitles)}: ${data.chair.name}`,
          });
        }
        if (data.viceChair?.id) {
          opts.push({
            id: data.viceChair.id,
            name: data.viceChair.name,
            role: "viceChair",
            label: `${getPartyRoleLabel(countryCode, "viceChair", data.leadershipTitles)}: ${data.viceChair.name}`,
          });
        }
        if (data.treasurer?.id) {
          opts.push({
            id: data.treasurer.id,
            name: data.treasurer.name,
            role: "treasurer",
            label: `${getPartyRoleLabel(countryCode, "treasurer", data.leadershipTitles)}: ${data.treasurer.name}`,
          });
        }
        const committeeIdSet = new Set(data.committeeIds ?? []);
        for (const m of data.members ?? []) {
          if (committeeIdSet.has(m.id)) {
            opts.push({
              id: m.id,
              name: m.name,
              role: "committeeMember",
              label: `${getPartyRoleLabel(countryCode, "committee")}: ${m.name}`,
            });
          }
        }
        // Campaigners are committee-confirmed, so the committee can strip
        // the seat back out without the chair (suggestion #269).
        for (const c of data.campaigners ?? []) {
          if (c?.id) {
            opts.push({
              id: c.id,
              name: c.name,
              role: "campaigner",
              label: `Campaigner: ${c.name}`,
            });
          }
        }
        const regularMembers = (data.members ?? [])
          .filter(
            (m) =>
              !m.isNPP &&
              m.id !== data.chair?.id &&
              m.id !== data.viceChair?.id &&
              m.id !== data.treasurer?.id &&
              !committeeIdSet.has(m.id) &&
              m.id !== characterId
          )
          .map((m) => ({ id: m.id, name: m.name }));

        setOfficers(opts);
        setExpellableMembers(regularMembers);
        setBannedMembers(data.expelledMembers ?? []);
        setRosterLoaded(true);
      }
    } catch {
      setMsg("Could not load party roster. Check your connection and try again.");
    } finally {
      setLoadingOfficers(false);
    }
  };

  const handleTypeChange = (t: ProposalType) => {
    setType(t);
    if (t === "merge") fetchParties();
    if (t === "removeOfficeHolder" || t === "expelMember" || t === "unbanMember") {
      fetchPartyRoster();
    }
  };

  const handleSubmit = async () => {
    setSubmitting(true);
    setMsg("");
    try {
      let body: Record<string, unknown> = { type };
      if (type === "rename") {
        body = { type, newName: newName.trim(), newAbbreviation: newAbbreviation.trim() };
      } else if (type === "positionShift") {
        body = { type, axis, direction };
      } else if (type === "merge") {
        if (!targetPartyId) {
          setMsg("Select a target party");
          setSubmitting(false);
          return;
        }
        const target = parties.find((p) => String(p.sequentialId) === targetPartyId);
        if (!target) {
          setMsg("Invalid target party");
          setSubmitting(false);
          return;
        }
        body = { type, targetPartyId: target.objectId };
      } else if (type === "electionMethod") {
        body = { type, method: electionMethod };
      } else if (type === "electionDuration") {
        if (
          electionDurationTurns < minimumDuration ||
          electionDurationTurns > NATIONAL_ELECTION_MAX_DURATION_TURNS
        ) {
          setMsg(t("invalid", { min: minimumDuration, max: NATIONAL_ELECTION_MAX_DURATION_TURNS }));
          setSubmitting(false);
          return;
        }
        body = { type, durationTurns: electionDurationTurns };
      } else if (type === "interimChairAppointment") {
        const candidate = interimChairOpportunity?.candidates.find((o) => o.id === removeOfficerId);
        if (!candidate || !interimChairOpportunity) {
          setMsg("Select an eligible committee member");
          setSubmitting(false);
          return;
        }
        body = {
          type,
          targetCharacterId: candidate.id,
          vacancyId: interimChairOpportunity.vacancyId,
          electionId: interimChairOpportunity.electionId,
        };
      } else if (type === "removeOfficeHolder") {
        if (!removeOfficerId) {
          setMsg("Select an officer to remove");
          setSubmitting(false);
          return;
        }
        const officer = officers.find((o) => o.id === removeOfficerId);
        if (!officer) {
          setMsg("Selected officer not found");
          setSubmitting(false);
          return;
        }
        body = { type, role: officer.role, targetCharacterId: officer.id };
      } else if (type === "expelMember") {
        if (!expelMemberId) {
          setMsg(tExpel("proposalSelectExpelError"));
          setSubmitting(false);
          return;
        }
        const trimmedReason = expelReason.trim();
        body = {
          type,
          targetCharacterId: expelMemberId,
          ...(trimmedReason ? { reason: trimmedReason } : {}),
        };
      } else if (type === "unbanMember") {
        if (!unbanMemberId) {
          setMsg(tExpel("proposalSelectUnbanError"));
          setSubmitting(false);
          return;
        }
        body = { type, targetCharacterId: unbanMemberId };
      } else if (type === "fundsApprovalPolicy") {
        const threshold = parseMoneyAmountInput(fundLimit);
        if (fundEnabled && (!Number.isSafeInteger(threshold) || threshold < 0)) {
          setMsg("Enter a non-negative whole amount for the limit.");
          setSubmitting(false);
          return;
        }
        body = {
          type,
          scope: fundScope,
          policy: fundEnabled ? { threshold, method: fundMethod } : null,
        };
      } else if (type === "transactionApprovalMode") {
        if (txnMode === currentTransactionApprovalMode) {
          setMsg(`Party is already in '${currentTransactionApprovalMode}' mode.`);
          setSubmitting(false);
          return;
        }
        body = { type, mode: txnMode };
      }

      const res = await fetch(`${partyApiUrl(country, partyId)}/committee/proposals`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) {
        setMsg(apiErrorText(data, "Failed to create proposal"));
      } else {
        setOpen(false);
        setNewName("");
        setNewAbbreviation("");
        setTargetPartyId("");
        setExpelMemberId("");
        setExpelReason("");
        setUnbanMemberId("");
        setRosterLoaded(false);
        setElectionDurationTurns(168);
        onCreated();
      }
    } catch {
      setMsg("Network error");
    } finally {
      setSubmitting(false);
    }
  };

  if (!open) {
    return (
      <button
        onClick={() => {
          setRosterLoaded(false);
          setOpen(true);
        }}
        className="text-body-sm px-3 py-1.5 rounded-lg border border-card-border bg-card hover:bg-card-hover text-muted hover:text-foreground transition-colors"
      >
        + New proposal
      </button>
    );
  }

  return (
    <div className="rounded-xl border border-card-border bg-card p-5 space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-body-lg font-semibold">New proposal</h3>
        <button
          onClick={() => setOpen(false)}
          className="text-body-sm text-muted hover:text-foreground"
        >
          Cancel
        </button>
      </div>

      {/* Type selector */}
      {isDefaultParty && <p className="text-body text-muted">{DEFAULT_PARTY_RENAME_ERROR}</p>}
      <div className="flex flex-wrap gap-2">
        {(
          [
            ...(isDefaultParty ? [] : ["rename"]),
            "positionShift",
            "electionMethod",
            "electionDuration",
            "removeOfficeHolder",
            "expelMember",
            "unbanMember",
            ...(interimChairOpportunity ? ["interimChairAppointment"] : []),
            "transactionApprovalMode",
            "fundsApprovalPolicy",
            ...(isChair ? ["merge"] : []),
          ] as ProposalType[]
        ).map((t) => (
          <button
            key={t}
            onClick={() => handleTypeChange(t)}
            className={`text-body-sm px-3 py-1 rounded-full border transition-colors ${
              type === t
                ? "border-primary bg-primary/10 text-primary"
                : "border-card-border text-muted hover:text-foreground"
            }`}
          >
            {t === "rename"
              ? "Rename"
              : t === "positionShift"
                ? "Position shift"
                : t === "electionMethod"
                  ? "Election method"
                  : t === "electionDuration"
                    ? "Election duration"
                    : t === "interimChairAppointment"
                      ? "Interim chair"
                      : t === "removeOfficeHolder"
                        ? "Remove officer"
                        : t === "expelMember"
                          ? tExpel("proposalTabExpel")
                          : t === "unbanMember"
                            ? tExpel("proposalTabUnban")
                            : t === "transactionApprovalMode"
                              ? "Approval mode"
                              : t === "fundsApprovalPolicy"
                                ? "Funds limits"
                                : "Merge"}
          </button>
        ))}
      </div>

      {/* Rename fields */}
      {type === "rename" && (
        <div className="space-y-3">
          <div>
            <label className="block text-body-sm text-muted mb-1">New name</label>
            <input
              className="w-full bg-background border border-card-border rounded px-3 py-1.5 text-body"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              maxLength={40}
              placeholder="Party name"
            />
          </div>
          <div>
            <label className="block text-body-sm text-muted mb-1">New abbreviation</label>
            <input
              className="w-full bg-background border border-card-border rounded px-3 py-1.5 text-body"
              value={newAbbreviation}
              onChange={(e) => setNewAbbreviation(e.target.value)}
              maxLength={6}
              placeholder="e.g. DEM"
            />
          </div>
        </div>
      )}

      {/* Position shift fields */}
      {type === "positionShift" && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-2">
            {(
              [
                { value: "economic", label: "Economic" },
                { value: "social", label: "Social" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.value}
                onClick={() => setAxis(opt.value)}
                className={`text-body-sm py-1.5 rounded border transition-colors ${
                  axis === opt.value
                    ? "border-primary bg-primary/10 text-primary"
                    : "border-card-border text-muted hover:text-foreground"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <div className="flex gap-2">
            <button
              onClick={() => setDirection(-1)}
              className={`flex-1 text-body-sm py-1.5 rounded border transition-colors ${
                direction === -1
                  ? "border-primary bg-primary/10 text-primary"
                  : "border-card-border text-muted hover:text-foreground"
              }`}
            >
              Left (−1)
            </button>
            <button
              onClick={() => setDirection(1)}
              className={`flex-1 text-body-sm py-1.5 rounded border transition-colors ${
                direction === 1
                  ? "border-primary bg-primary/10 text-primary"
                  : "border-card-border text-muted hover:text-foreground"
              }`}
            >
              Right (+1)
            </button>
          </div>
          <p className="text-body-sm text-muted">
            Position shifts move the selected axis by ±1 (clamped to ±5). Each axis carries its own
            336-turn cooldown after a successful shift.
          </p>
        </div>
      )}

      {/* Election method */}
      {type === "electionMethod" && (
        <div className="space-y-2">
          <label className="block text-body-sm text-muted">Leadership election method</label>
          {ELECTION_METHOD_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              onClick={() => setElectionMethod(opt.value)}
              className={`w-full text-left px-3 py-2 rounded border text-body-sm transition-colors ${
                electionMethod === opt.value
                  ? "border-primary bg-primary/10 text-primary"
                  : "border-card-border text-muted hover:text-foreground"
              }`}
            >
              <div className="font-medium">{opt.label}</div>
              <div className="text-muted mt-0.5">{opt.description}</div>
            </button>
          ))}
        </div>
      )}

      {/* Election duration */}
      {type === "electionDuration" && (
        <div className="space-y-2">
          <label className="block text-body-sm text-muted">
            {t("label", { min: minimumDuration, max: NATIONAL_ELECTION_MAX_DURATION_TURNS })}
          </label>
          <input
            type="number"
            min={minimumDuration}
            max={NATIONAL_ELECTION_MAX_DURATION_TURNS}
            step={1}
            className="w-full bg-background border border-card-border rounded px-3 py-1.5 text-body"
            value={electionDurationTurns}
            onChange={(e) => setElectionDurationTurns(Number(e.target.value))}
          />
          <p className="text-body-sm text-muted">
            {isUkLeadershipDurationCountry(countryCode) ? t("ukShort") : t("standard")}
          </p>
        </div>
      )}

      {/* Remove Officer */}
      {type === "interimChairAppointment" && (
        <div>
          <label htmlFor="interim-chair-candidate" className="block text-body-sm text-muted mb-1">
            Committee member to appoint
          </label>
          <select
            id="interim-chair-candidate"
            className="w-full bg-background border border-card-border rounded px-3 py-1.5 text-body"
            value={removeOfficerId}
            onChange={(e) => setRemoveOfficerId(e.target.value)}
          >
            <option value="">Select committee member...</option>
            {interimChairOpportunity?.candidates.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>
          <p className="text-body-sm text-muted mt-1">
            The committee choice serves until the scheduled chair election. A selected vice chair
            keeps that office.
          </p>
        </div>
      )}

      {type === "removeOfficeHolder" && (
        <div>
          <label className="block text-body-sm text-muted mb-1">Officer to remove</label>
          {loadingOfficers ? (
            <p className="text-body-sm text-muted">Loading officers…</p>
          ) : officers.length === 0 ? (
            <p className="text-body-sm text-muted">No removable officers (all seats vacant).</p>
          ) : (
            <select
              className="w-full bg-background border border-card-border rounded px-3 py-1.5 text-body"
              value={removeOfficerId}
              onChange={(e) => setRemoveOfficerId(e.target.value)}
            >
              <option value="">Select officer…</option>
              {officers.map((o) => {
                const lock = lockFor(o);
                return (
                  <option key={`${o.role}-${o.id}`} value={o.id} disabled={!!lock}>
                    {lock ? `${o.label} (locked until turn ${lock.unlocksAtTurn})` : o.label}
                  </option>
                );
              })}
            </select>
          )}
          {!loadingOfficers && officers.some((o) => lockFor(o)) && (
            <ul className="text-body-sm text-muted mt-1 space-y-0.5">
              {officers.map((o) => {
                const lock = lockFor(o);
                return lock ? (
                  <li key={`lock-${o.role}-${o.id}`}>
                    {o.name}: {lock.message}
                  </li>
                ) : null;
              })}
            </ul>
          )}
          <p className="text-body-sm text-muted mt-1">
            The target is excluded from voting on their own removal. 60% of remaining filled
            committee + leadership roles must vote yes. If a chair is removed, the vice-chair acts
            as chair until a new chair is elected or admin-appointed. Removing a campaigner strips
            their Build Org and NPP Management rights; the chair can also fire one directly. A
            removal vote cannot be opened against someone for 24 turns after they took the seat, or
            for 24 turns after a vote to remove them failed or expired.
          </p>
        </div>
      )}

      {type === "expelMember" && (
        <div className="space-y-3">
          <div>
            <label htmlFor="expel-member-select" className="block text-body-sm text-muted mb-1">
              {tExpel("proposalExpelSelectLabel")}
            </label>
            {loadingOfficers ? (
              <p className="text-body-sm text-muted">{tExpel("proposalLoadingMembers")}</p>
            ) : expellableMembers.length === 0 ? (
              <p className="text-body-sm text-muted">{tExpel("proposalNoEligibleMembers")}</p>
            ) : (
              <select
                id="expel-member-select"
                className="w-full bg-background border border-card-border rounded px-3 py-1.5 text-body"
                value={expelMemberId}
                onChange={(e) => setExpelMemberId(e.target.value)}
              >
                <option value="">{tExpel("selectMemberPlaceholder")}</option>
                {expellableMembers.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            )}
          </div>
          <div>
            <label htmlFor="expel-member-reason" className="block text-body-sm text-muted mb-1">
              {tExpel("reasonLabel")}
            </label>
            <input
              id="expel-member-reason"
              type="text"
              className="w-full bg-background border border-card-border rounded px-3 py-1.5 text-body"
              value={expelReason}
              onChange={(e) => setExpelReason(e.target.value)}
              maxLength={EXPULSION_REASON_MAX_LENGTH}
              placeholder={tExpel("proposalExpelReasonPlaceholder")}
            />
          </div>
          <p className="text-body-sm text-muted">{tExpel("proposalExpelHelp")}</p>
        </div>
      )}

      {type === "unbanMember" && (
        <div className="space-y-2">
          <label htmlFor="unban-member-select" className="block text-body-sm text-muted mb-1">
            {tExpel("proposalUnbanSelectLabel")}
          </label>
          {loadingOfficers ? (
            <p className="text-body-sm text-muted">{tExpel("proposalLoadingBanned")}</p>
          ) : bannedMembers.length === 0 ? (
            <p className="text-body-sm text-muted">{tExpel("bannedEmpty")}</p>
          ) : (
            <select
              id="unban-member-select"
              className="w-full bg-background border border-card-border rounded px-3 py-1.5 text-body"
              value={unbanMemberId}
              onChange={(e) => setUnbanMemberId(e.target.value)}
            >
              <option value="">{tExpel("proposalSelectBannedPlaceholder")}</option>
              {bannedMembers.map((b) => (
                <option key={b.characterId} value={b.characterId}>
                  {tExpel("proposalBannedOption", {
                    name: b.characterName,
                    turn: b.expelledAtTurn,
                  })}
                </option>
              ))}
            </select>
          )}
          <p className="text-body-sm text-muted">{tExpel("proposalUnbanHelp")}</p>
        </div>
      )}

      {type === "fundsApprovalPolicy" && (
        <div className="space-y-3">
          <label className="block">
            Transaction type
            <select
              className="block w-full bg-background border border-card-border rounded p-2"
              value={fundScope}
              onChange={(e) => setFundScope(e.target.value as "request" | "send")}
            >
              <option value="request">Member requests</option>
              <option value="send">Leadership sends to members</option>
            </select>
          </label>
          <label className="block">
            Policy
            <select
              className="block w-full bg-background border border-card-border rounded p-2"
              value={fundEnabled ? "set" : "remove"}
              onChange={(e) => setFundEnabled(e.target.value === "set")}
            >
              <option value="set">Set a limit</option>
              <option value="remove">Remove limit</option>
            </select>
          </label>
          {fundEnabled && (
            <>
              <label className="block">
                Limit (
                {currencyCode ?? COUNTRY_CURRENCY_MAP[countryCode.toUpperCase() as CountryId]})
                <input
                  className="block w-full bg-background border border-card-border rounded p-2"
                  value={fundLimit}
                  onChange={(e) => setFundLimit(e.target.value)}
                  inputMode="decimal"
                />
              </label>
              <label className="block">
                Approval above the limit
                <select
                  className="block w-full bg-background border border-card-border rounded p-2"
                  value={fundMethod}
                  onChange={(e) => setFundMethod(e.target.value as typeof fundMethod)}
                >
                  <option value="committee_vote">Formal committee vote</option>
                  <option value="leadership">Another leadership member</option>
                  <option value="leadership_or_committee">
                    Another leader or one committee member
                  </option>
                  <option value="leadership_or_vote">
                    Another leader or a formal committee vote
                  </option>
                </select>
              </label>
            </>
          )}
          <p className="text-body-sm text-muted">
            Applies only to new transactions above this limit. Existing two-officer requirements
            still apply in double mode.
          </p>
        </div>
      )}

      {/* Transaction approval mode */}
      {type === "transactionApprovalMode" && (
        <div className="space-y-2">
          <label className="block text-body-sm text-muted">Treasury action approval mode</label>
          {[
            {
              value: "double" as const,
              label: "Two-person approval",
              description:
                "Send to Member and Transfer to State Party require Treasurer + Chair/VC to both approve before executing.",
            },
            {
              value: "single" as const,
              label: "Single-person approval",
              description:
                "Authorized officers can execute Send/Transfer immediately (legacy behavior).",
            },
          ].map((opt) => {
            const isCurrent = opt.value === currentTransactionApprovalMode;
            return (
              <button
                key={opt.value}
                onClick={() => !isCurrent && setTxnMode(opt.value)}
                disabled={isCurrent}
                className={`w-full text-left px-3 py-2 rounded border text-body-sm transition-colors ${
                  isCurrent
                    ? "border-card-border text-muted opacity-50 cursor-not-allowed"
                    : txnMode === opt.value
                      ? "border-primary bg-primary/10 text-primary"
                      : "border-card-border text-muted hover:text-foreground"
                }`}
              >
                <div className="font-medium">
                  {opt.label}
                  {isCurrent && <span className="ml-2 text-body-sm">current</span>}
                </div>
                <div className="text-muted mt-0.5">{opt.description}</div>
              </button>
            );
          })}
          <p className="text-body-sm text-muted">
            Affects future Send-to-Member and Transfer-to-State-Party actions only. Pending
            transactions already in flight finish in their original mode.
          </p>
        </div>
      )}

      {/* Merge target */}
      {type === "merge" && (
        <div>
          <label className="block text-body-sm text-muted mb-1">Merge into party</label>
          {loadingParties ? (
            <p className="text-body-sm text-muted">Loading parties…</p>
          ) : (
            <select
              className="w-full bg-background border border-card-border rounded px-3 py-1.5 text-body"
              value={targetPartyId}
              onChange={(e) => setTargetPartyId(e.target.value)}
            >
              <option value="">Select party…</option>
              {parties.map((p) => (
                <option key={p.sequentialId} value={String(p.sequentialId)}>
                  {p.name} ({p.abbreviation})
                </option>
              ))}
            </select>
          )}
          <p className="text-body-sm text-muted mt-1">
            Both committees must pass for the merge to take effect.
          </p>
          <div className="mt-3">
            <MergerNppWarning />
          </div>
        </div>
      )}

      {msg && <p className="text-body-sm text-red-400">{msg}</p>}

      <button
        onClick={handleSubmit}
        disabled={submitting}
        className="w-full py-2 rounded-lg bg-primary text-primary-foreground text-body font-medium hover:bg-primary/90 transition-colors disabled:bg-card-border disabled:text-muted disabled:hover:bg-card-border"
      >
        {submitting ? "Submitting…" : "Submit proposal"}
      </button>
    </div>
  );
}
