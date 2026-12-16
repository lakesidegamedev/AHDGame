"use client";
import { displayCanadianRegionCode } from "@/lib/countries/ca/regionCodes";

import { useCallback, useEffect, useState } from "react";
import { useGameEvents } from "@/hooks/useGameEvents";
import { CAUCUS_NPP_RECRUIT_COOLDOWN_TURNS } from "@/lib/constants/partyOrg";
import { Slider } from "@/components/ui";
import { normalizeDiscordInviteUrl } from "@/lib/discord/invite";
import type {
  CaucusListEntry,
  CaucusDetail,
  RosterEntry,
  RecruitableNppResponse,
} from "./caucusTypes";
import { apiBase, relationshipBadge, recruitStatusTone, formatHoursMinutes } from "./caucusUtils";
import { useChairSubtabState } from "./useChairSubtabState";
import type { CountryId } from "@/lib/constants/countriesCore";
import {
  countDistinctOfficers,
  formatPayoutCap,
  getEffectivePlayerPayoutCap,
  PAYOUT_CAP_MULTI_OFFICER_MULTIPLIER,
} from "@/lib/treasury/payoutCapValues";
import { NppAbbr } from "@/components/elections/NppAbbr";
import { apiErrorText } from "@/lib/errors/catalog";

export function ChairSubtab({
  countryCode,
  partyId,
  caucus,
  detail,
  isChair,
  refreshDetail,
  refreshRoster,
  refreshList,
  setMsg,
}: {
  countryCode: string;
  partyId: string;
  caucus: CaucusListEntry;
  detail: CaucusDetail;
  isChair: boolean;
  refreshDetail: () => Promise<void>;
  refreshRoster: () => Promise<void>;
  refreshList: () => Promise<void>;
  setMsg: (text: string | null) => void;
}) {
  const { state, dispatch } = useChairSubtabState(caucus);
  const [declared, setDeclared] = useState(!!caucus.ideology);
  const [economic, setEconomic] = useState(caucus.ideology?.economic ?? 0);
  const [social, setSocial] = useState(caucus.ideology?.social ?? 0);
  const [uploadingLogo, setUploadingLogo] = useState(false);
  useEffect(() => {
    setDeclared(!!caucus.ideology);
    setEconomic(caucus.ideology?.economic ?? 0);
    setSocial(caucus.ideology?.social ?? 0);
  }, [caucus.id, caucus.ideology?.economic, caucus.ideology?.social]);
  const {
    taxRate,
    name,
    description,
    color,
    motto,
    discordInviteUrl,
    savingMeta,
    newTopic,
    newStance,
    newNote,
    newWeight,
    addingPosition,
    memberOptions,
    loadingMembers,
    selectedMemberId,
    recruitableNpps,
    loadingRecruitableNpps,
    selectedRecruitNppId,
    caucusRecruitCooldownUntil,
    caucusRecruitTurnsRemaining,
    recruitingNpp,
    memberSendAmount,
    nationalTransferAmount,
    sendingFunds,
    transferringFunds,
  } = state;

  const trimmedDiscordInviteUrl = discordInviteUrl.trim();
  const normalizedDiscordInviteUrl = normalizeDiscordInviteUrl(trimmedDiscordInviteUrl);
  const hasDiscordValidationError = !!trimmedDiscordInviteUrl && !normalizedDiscordInviteUrl;

  const loadPlayerMembers = useCallback(async () => {
    dispatch({ type: "SET_LOADING_MEMBERS", value: true });
    try {
      const res = await fetch(
        `${apiBase(countryCode, partyId)}/${caucus.slug}/roster?filter=players`,
        { cache: "no-store" }
      );
      if (!res.ok) return;
      const data = (await res.json()) as { items: RosterEntry[] };
      dispatch({
        type: "SET_MEMBERS",
        options: data.items.map((entry) => ({
          id: entry.memberId,
          name: entry.name,
          homeState: entry.homeState,
        })),
      });
    } finally {
      dispatch({ type: "SET_LOADING_MEMBERS", value: false });
    }
  }, [countryCode, partyId, caucus.slug, dispatch]);

  const loadRecruitableNpps = useCallback(async () => {
    dispatch({ type: "SET_LOADING_RECRUITABLES", value: true });
    try {
      const res = await fetch(
        `${apiBase(countryCode, partyId)}/${caucus.slug}/members?memberType=npp`,
        { cache: "no-store" }
      );
      if (!res.ok) return;
      const data = (await res.json()) as RecruitableNppResponse;
      dispatch({
        type: "SET_RECRUITABLES",
        options: data.items,
        cooldownUntil: data.cooldownUntil,
        cooldownTurnsRemaining: data.cooldownTurnsRemaining,
      });
    } finally {
      dispatch({ type: "SET_LOADING_RECRUITABLES", value: false });
    }
  }, [countryCode, partyId, caucus.slug, dispatch]);

  useEffect(() => {
    dispatch({ type: "RESET_META", caucus });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    caucus.taxRate,
    caucus.name,
    caucus.description,
    caucus.color,
    caucus.motto,
    caucus.discordInviteUrl,
  ]);

  useEffect(() => {
    if (!isChair) {
      dispatch({ type: "SET_LOADING_MEMBERS", value: false });
      dispatch({ type: "SET_LOADING_RECRUITABLES", value: false });
      dispatch({
        type: "SET_RECRUITABLES",
        options: [],
        cooldownUntil: null,
        cooldownTurnsRemaining: 0,
      });
      return;
    }
    void loadPlayerMembers();
    void loadRecruitableNpps();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isChair, loadPlayerMembers, loadRecruitableNpps]);

  useGameEvents(
    () => {
      void loadRecruitableNpps();
    },
    ["turn_complete"],
    isChair && caucusRecruitTurnsRemaining > 0
  );

  useEffect(() => {
    if (!isChair || !caucusRecruitCooldownUntil) return;
    const timeout = window.setTimeout(
      () => void loadRecruitableNpps(),
      Math.max(0, Date.parse(caucusRecruitCooldownUntil) - Date.now())
    );
    return () => window.clearTimeout(timeout);
  }, [isChair, caucusRecruitCooldownUntil, loadRecruitableNpps]);

  if (!isChair) {
    return (
      <div className="rounded-lg border border-card-border bg-card p-5 text-center text-body text-muted">
        Only the Caucus Chair can edit settings here. View positions, the roster, and caucus details
        via the other sub-tabs.
      </div>
    );
  }

  async function saveMeta() {
    if (hasDiscordValidationError) {
      setMsg("Error: Discord link must be a valid Discord invite URL.");
      return;
    }
    dispatch({ type: "SET_SAVING_META", value: true });
    setMsg(null);
    try {
      const res = await fetch(`${apiBase(countryCode, partyId)}/${caucus.slug}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          description,
          color,
          motto: motto || undefined,
          discordInviteUrl: normalizedDiscordInviteUrl,
          taxRate,
          ideology: declared ? { economic, social } : null,
        }),
      });
      const data = (await res.json()) as { success?: boolean; error?: string };
      if (!res.ok || !data.success) {
        setMsg(`Error: ${apiErrorText(data, "Failed to save.")}`);
      } else {
        setMsg("Success: Caucus updated.");
        await Promise.all([refreshDetail(), refreshList()]);
      }
    } finally {
      dispatch({ type: "SET_SAVING_META", value: false });
    }
  }

  async function uploadLogo(file: File) {
    setUploadingLogo(true);
    setMsg(null);
    try {
      const form = new FormData();
      form.set("file", file);
      const res = await fetch(`${apiBase(countryCode, partyId)}/${caucus.slug}/logo`, {
        method: "POST",
        body: form,
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) setMsg(`Error: ${apiErrorText(data, "Failed to upload logo.")}`);
      else {
        setMsg("Success: Caucus logo updated.");
        await Promise.all([refreshDetail(), refreshList()]);
      }
    } catch {
      setMsg("Error: Failed to upload logo.");
    } finally {
      setUploadingLogo(false);
    }
  }

  async function addPosition() {
    if (!newTopic.trim() || !newStance.trim()) return;
    dispatch({ type: "SET_ADDING_POSITION", value: true });
    setMsg(null);
    try {
      const res = await fetch(`${apiBase(countryCode, partyId)}/${caucus.slug}/positions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          topic: newTopic.trim(),
          stance: newStance.trim(),
          note: newNote.trim() || undefined,
          weight: newWeight,
        }),
      });
      const data = (await res.json()) as { success?: boolean; error?: string };
      if (!res.ok || !data.success) {
        setMsg(`Error: ${apiErrorText(data, "Failed to add position.")}`);
      } else {
        setMsg("Success: Position added.");
        dispatch({ type: "CLEAR_NEW_POSITION" });
        await refreshDetail();
      }
    } finally {
      dispatch({ type: "SET_ADDING_POSITION", value: false });
    }
  }

  async function deletePosition(positionId: string) {
    if (!confirm("Remove this position?")) return;
    setMsg(null);
    const res = await fetch(
      `${apiBase(countryCode, partyId)}/${caucus.slug}/positions/${positionId}`,
      { method: "DELETE" }
    );
    const data = (await res.json()) as { success?: boolean; error?: string };
    if (!res.ok || !data.success) {
      setMsg(`Error: ${apiErrorText(data, "Failed to delete.")}`);
    } else {
      setMsg("Success: Position removed.");
      await refreshDetail();
    }
  }

  async function recruitNppToCaucus() {
    if (!selectedRecruitNppId) return;
    dispatch({ type: "SET_RECRUITING_NPP", value: true });
    setMsg(null);
    try {
      const res = await fetch(`${apiBase(countryCode, partyId)}/${caucus.slug}/members`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ memberType: "npp", memberId: selectedRecruitNppId }),
      });
      const data = (await res.json()) as { success?: boolean; error?: string };
      if (!res.ok || !data.success) {
        setMsg(`Error: ${apiErrorText(data, "Failed to recruit NPP.")}`);
      } else {
        const selectedNpp = recruitableNpps.find((option) => option.id === selectedRecruitNppId);
        setMsg(`Success: ${selectedNpp?.name ?? "NPP"} joined the caucus.`);
        await Promise.all([refreshDetail(), refreshList(), refreshRoster(), loadRecruitableNpps()]);
      }
    } finally {
      dispatch({ type: "SET_RECRUITING_NPP", value: false });
    }
  }

  async function sendFundsToMember() {
    const amount = Number(memberSendAmount);
    if (!selectedMemberId || !Number.isFinite(amount) || amount < 1000) return;
    dispatch({ type: "SET_SENDING_FUNDS", value: true });
    setMsg(null);
    try {
      const res = await fetch(`${apiBase(countryCode, partyId)}/${caucus.slug}/send`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ characterId: selectedMemberId, amount }),
      });
      const data = (await res.json()) as { error?: string; message?: string };
      if (!res.ok) {
        setMsg(`Error: ${apiErrorText(data, "Failed to send caucus funds.")}`);
      } else {
        const selectedMember = memberOptions.find((option) => option.id === selectedMemberId);
        setMsg(
          `Success: Sent $${amount.toLocaleString("en-US")} to ${selectedMember?.name ?? "member"}.`
        );
        dispatch({ type: "CLEAR_MEMBER_SEND" });
        await Promise.all([refreshDetail(), refreshList()]);
      }
    } finally {
      dispatch({ type: "SET_SENDING_FUNDS", value: false });
    }
  }

  async function transferFundsToNationalParty() {
    const amount = Number(nationalTransferAmount);
    if (!Number.isFinite(amount) || amount < 1000) return;
    dispatch({ type: "SET_TRANSFERRING_FUNDS", value: true });
    setMsg(null);
    try {
      const res = await fetch(`${apiBase(countryCode, partyId)}/${caucus.slug}/transfer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amount }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setMsg(`Error: ${apiErrorText(data, "Failed to transfer caucus funds.")}`);
      } else {
        setMsg("Success: Transferred caucus funds to the National Party.");
        dispatch({ type: "CLEAR_NATIONAL_TRANSFER" });
        await Promise.all([refreshDetail(), refreshList()]);
      }
    } finally {
      dispatch({ type: "SET_TRANSFERRING_FUNDS", value: false });
    }
  }

  const selectedRecruitNpp =
    recruitableNpps.find((option) => option.id === selectedRecruitNppId) ?? null;
  const selectedRelationshipBadge = relationshipBadge(selectedRecruitNpp?.relationshipScore ?? 0);
  const cooldownRemaining =
    caucusRecruitTurnsRemaining > 0
      ? `${caucusRecruitTurnsRemaining} ${caucusRecruitTurnsRemaining === 1 ? "turn" : "turns"}`
      : caucusRecruitCooldownUntil && formatHoursMinutes(caucusRecruitCooldownUntil);
  const recruitmentStatusChip =
    cooldownRemaining || caucusRecruitCooldownUntil
      ? {
          label: cooldownRemaining
            ? `Cooldown: ${cooldownRemaining} remaining`
            : "Recruitment cooldown",
          className: "border-error/40 bg-error/15 text-error",
        }
      : {
          label: "Recruitment available",
          className: "border-success/40 bg-success/15 text-success",
        };

  return (
    <div className="space-y-4">
      {/* Settings */}
      <div className="space-y-3 rounded-lg border border-card-border bg-card p-5">
        <h3 className="text-body-lg font-semibold text-muted">Caucus settings</h3>
        <label className="block text-body-sm text-muted">
          Caucus logo (JPEG, PNG, WebP or GIF; up to 2 MB)
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif"
            disabled={uploadingLogo}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void uploadLogo(file);
              e.target.value = "";
            }}
            className="block mt-1"
          />
        </label>
        <label className="block text-body-sm text-muted">
          <input
            type="checkbox"
            checked={declared}
            onChange={(e) => setDeclared(e.target.checked)}
          />{" "}
          Declare caucus ideology
        </label>
        {declared && (
          <div className="grid gap-3 sm:grid-cols-2">
            <label>
              Economic (left −5 to right +5)
              <input
                type="number"
                min={-5}
                max={5}
                step={1}
                value={economic}
                onChange={(e) => setEconomic(Number(e.target.value))}
                className="block w-full rounded border bg-background p-2"
              />
            </label>
            <label>
              Social (liberal −5 to traditional +5)
              <input
                type="number"
                min={-5}
                max={5}
                step={1}
                value={social}
                onChange={(e) => setSocial(Number(e.target.value))}
                className="block w-full rounded border bg-background p-2"
              />
            </label>
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-body-sm text-muted">
            Name
            <input
              value={name}
              onChange={(e) => dispatch({ type: "SET_NAME", value: e.target.value })}
              className="mt-1 w-full rounded-md border border-card-border bg-background px-3 py-2 text-body normal-case tracking-normal"
            />
          </label>
          <label className="text-body-sm text-muted">
            Color
            <div className="mt-1 flex items-center gap-2">
              <input
                type="color"
                value={color}
                onChange={(e) => dispatch({ type: "SET_COLOR", value: e.target.value })}
                className="h-9 w-12 rounded border border-card-border bg-background"
              />
              <span className="font-mono text-body-sm normal-case tracking-normal">{color}</span>
            </div>
          </label>
        </div>
        <label className="block text-body-sm text-muted">
          Motto (optional)
          <input
            value={motto}
            onChange={(e) => dispatch({ type: "SET_MOTTO", value: e.target.value })}
            className="mt-1 w-full rounded-md border border-card-border bg-background px-3 py-2 text-body normal-case tracking-normal"
            maxLength={120}
          />
        </label>
        <label className="block text-body-sm text-muted">
          Discord invite
          <input
            type="url"
            value={discordInviteUrl}
            onChange={(e) => dispatch({ type: "SET_DISCORD_INVITE_URL", value: e.target.value })}
            placeholder="https://discord.gg/your-invite"
            aria-invalid={hasDiscordValidationError}
            className={`mt-1 w-full rounded-md border bg-background px-3 py-2 text-body normal-case tracking-normal ${
              hasDiscordValidationError ? "border-error/60" : "border-card-border"
            }`}
          />
        </label>
        <label className="block text-body-sm text-muted">
          Description
          <textarea
            value={description}
            onChange={(e) => dispatch({ type: "SET_DESCRIPTION", value: e.target.value })}
            className="mt-1 w-full rounded-md border border-card-border bg-background px-3 py-2 text-body normal-case tracking-normal"
            rows={2}
            maxLength={500}
          />
        </label>
        <label className="block text-body-sm text-muted">
          Caucus tax | {taxRate}% (capped at 5%)
          <div className="mt-3 w-full sm:w-1/2">
            <Slider
              min={0}
              max={5}
              step={0.5}
              value={taxRate}
              onChange={(e) =>
                dispatch({ type: "SET_TAX_RATE", value: parseFloat(e.target.value) })
              }
              className="w-full"
              aria-label="Edit caucus tax"
            />
          </div>
        </label>
        <p className={`text-body-sm ${hasDiscordValidationError ? "text-error" : "text-muted"}`}>
          {hasDiscordValidationError
            ? "Enter a valid Discord invite URL such as https://discord.gg/your-invite or https://discord.com/invite/your-invite."
            : "This invite appears in the caucus header for party members."}
        </p>
        <div className="flex justify-end">
          <button
            type="button"
            onClick={saveMeta}
            disabled={savingMeta || hasDiscordValidationError}
            className="rounded-md border border-primary/60 bg-primary/15 px-4 py-2 text-body font-semibold text-primary transition-colors hover:bg-primary/25 disabled:opacity-50"
          >
            {savingMeta ? "Saving..." : "Save changes"}
          </button>
        </div>
      </div>

      {/* Recruit NPP */}
      <div className="space-y-3 rounded-lg border border-card-border bg-card p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="text-body-lg font-semibold text-muted">Recruit NPP to caucus</h3>
            <p className="mt-2 text-body text-muted">
              Caucus recruitment is gated by the Chair&apos;s relationship with that NPP.
              Relationship must be at least 60. The caucus must wait
              {` ${CAUCUS_NPP_RECRUIT_COOLDOWN_TURNS} turns`} after recruiting an NPP.
            </p>
          </div>
          <span
            className={`rounded-full border px-3 py-1 text-body-sm font-semibold ${recruitmentStatusChip.className}`}
          >
            {recruitmentStatusChip.label}
          </span>
        </div>

        <label className="block text-body-sm text-muted">
          <NppAbbr />
          <select
            value={selectedRecruitNppId}
            onChange={(e) => dispatch({ type: "SET_SELECTED_RECRUIT_NPP", id: e.target.value })}
            disabled={loadingRecruitableNpps || recruitableNpps.length === 0}
            className="mt-1 w-full rounded-md border border-card-border bg-background px-3 py-2 text-body normal-case tracking-normal disabled:opacity-50"
          >
            {recruitableNpps.length === 0 ? (
              <option value="">
                {loadingRecruitableNpps
                  ? "Loading NPPs..."
                  : "No same-party NPPs currently qualify"}
              </option>
            ) : (
              recruitableNpps.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.name} ({displayCanadianRegionCode(option.homeState)})
                </option>
              ))
            )}
          </select>
        </label>

        {selectedRecruitNpp && (
          <div className="rounded-lg border border-card-border bg-background/50 p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="text-body font-semibold">{selectedRecruitNpp.name}</div>
                <div className="mt-1 text-body-sm text-muted">
                  {displayCanadianRegionCode(selectedRecruitNpp.homeState)}
                  {selectedRecruitNpp.currentOfficeLabel
                    ? ` | ${selectedRecruitNpp.currentOfficeLabel}`
                    : ""}
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <span
                  className={`rounded-full border px-2 py-1 text-body-sm font-semibold ${selectedRelationshipBadge.className}`}
                >
                  {selectedRelationshipBadge.label} {selectedRecruitNpp.relationshipScore}
                </span>
                <span
                  className={`rounded-full border px-2 py-1 text-body-sm font-semibold ${recruitStatusTone(selectedRecruitNpp.status)}`}
                >
                  {selectedRecruitNpp.statusLabel}
                </span>
              </div>
            </div>
          </div>
        )}

        <div className="flex justify-end">
          <button
            type="button"
            onClick={recruitNppToCaucus}
            disabled={
              recruitingNpp ||
              loadingRecruitableNpps ||
              !selectedRecruitNpp ||
              !selectedRecruitNpp.eligible ||
              !selectedRecruitNppId
            }
            className="rounded-md border border-primary/60 bg-primary/15 px-4 py-2 text-body font-semibold text-primary transition-colors hover:bg-primary/25 disabled:opacity-50"
          >
            {recruitingNpp ? "Recruiting..." : "Recruit NPP"}
          </button>
        </div>
      </div>

      {/* Fund transfers */}
      <div className="grid gap-4 xl:grid-cols-2">
        <div className="space-y-3 rounded-lg border border-card-border bg-card p-5">
          <h3 className="text-body-lg font-semibold text-muted">Send to caucus member</h3>
          <p className="text-body text-muted">
            Move caucus funds directly to an active player member&apos;s campaign account.
          </p>
          <p className="text-body-sm text-muted">
            {/* Counted here rather than sent from the server, which is safe
                ONLY because the caucus payload carries raw `chairId` /
                `viceChairId` with no ban filtering, so it matches what the
                send route counts. The party and state party payloads DO drop
                a banned holder, which is why those two read a server-sent
                `seatedOfficers` instead. If ban filtering is ever added here,
                switch this to a server-sent count or it will quietly show a
                lower ceiling than the server enforces. */}
            Caucus funds count towards the same per-turn ceiling as party funds:{" "}
            {formatPayoutCap(
              countryCode.toUpperCase() as CountryId,
              getEffectivePlayerPayoutCap(
                countryCode.toUpperCase() as CountryId,
                countDistinctOfficers([caucus.chairId, caucus.viceChairId])
              )
            )}{" "}
            per member per turn across the national treasury, state parties and caucuses combined.
            Nothing moves in the last two turns before a party leadership election closes.{" "}
            {countDistinctOfficers([caucus.chairId, caucus.viceChairId]) >= 2
              ? `The ceiling is ${PAYOUT_CAP_MULTI_OFFICER_MULTIPLIER} times the base one while this caucus has both a Chair and a Vice-Chair seated.`
              : `Seating both a Chair and a Vice-Chair would raise it ${PAYOUT_CAP_MULTI_OFFICER_MULTIPLIER} times.`}
          </p>
          <label className="block text-body-sm text-muted">
            Member
            <select
              value={selectedMemberId}
              onChange={(e) => dispatch({ type: "SET_SELECTED_MEMBER", id: e.target.value })}
              disabled={loadingMembers || memberOptions.length === 0}
              className="mt-1 w-full rounded-md border border-card-border bg-background px-3 py-2 text-body normal-case tracking-normal disabled:opacity-50"
            >
              {memberOptions.length === 0 ? (
                <option value="">
                  {loadingMembers ? "Loading members..." : "No player members available"}
                </option>
              ) : (
                memberOptions.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.name} ({displayCanadianRegionCode(option.homeState)})
                  </option>
                ))
              )}
            </select>
          </label>
          <label className="block text-body-sm text-muted">
            Amount
            <input
              type="number"
              min={1000}
              step={1000}
              value={memberSendAmount}
              onChange={(e) => dispatch({ type: "SET_MEMBER_SEND_AMOUNT", value: e.target.value })}
              placeholder="1000"
              className="mt-1 w-full rounded-md border border-card-border bg-background px-3 py-2 text-body normal-case tracking-normal"
            />
          </label>
          <div className="text-body-sm text-muted">
            Available: ${caucus.treasury.toLocaleString("en-US")} · Minimum: $1,000
          </div>
          <div className="flex justify-end">
            <button
              type="button"
              onClick={sendFundsToMember}
              disabled={
                sendingFunds ||
                memberOptions.length === 0 ||
                !selectedMemberId ||
                Number(memberSendAmount) < 1000
              }
              className="rounded-md border border-primary/60 bg-primary/15 px-4 py-2 text-body font-semibold text-primary transition-colors hover:bg-primary/25 disabled:opacity-50"
            >
              {sendingFunds ? "Sending..." : "Send funds"}
            </button>
          </div>
        </div>

        <div className="space-y-3 rounded-lg border border-card-border bg-card p-5">
          <h3 className="text-body-lg font-semibold text-muted">Transfer to national party</h3>
          <p className="text-body text-muted">
            Return caucus treasury funds to the parent National Party treasury.
          </p>
          <label className="block text-body-sm text-muted">
            Amount
            <input
              type="number"
              min={1000}
              step={1000}
              value={nationalTransferAmount}
              onChange={(e) =>
                dispatch({ type: "SET_NATIONAL_TRANSFER_AMOUNT", value: e.target.value })
              }
              placeholder="1000"
              className="mt-1 w-full rounded-md border border-card-border bg-background px-3 py-2 text-body normal-case tracking-normal"
            />
          </label>
          <div className="text-body-sm text-muted">
            Available: ${caucus.treasury.toLocaleString("en-US")} · Minimum: $1,000
          </div>
          <div className="flex justify-end">
            <button
              type="button"
              onClick={transferFundsToNationalParty}
              disabled={transferringFunds || Number(nationalTransferAmount) < 1000}
              className="rounded-md border border-primary/60 bg-primary/15 px-4 py-2 text-body font-semibold text-primary transition-colors hover:bg-primary/25 disabled:opacity-50"
            >
              {transferringFunds ? "Transferring..." : "Transfer funds"}
            </button>
          </div>
        </div>
      </div>

      {/* Policy positions */}
      <div className="space-y-3 rounded-lg border border-card-border bg-card p-5">
        <h3 className="text-body-lg font-semibold text-muted">Key policy positions</h3>
        {detail.positions.length === 0 ? (
          <p className="text-body italic text-muted">
            No positions yet - add the caucus&apos;s stated stances below.
          </p>
        ) : (
          <ul className="space-y-2">
            {detail.positions.map((position) => (
              <li
                key={position.id}
                className="flex items-start gap-3 rounded border border-card-border bg-background/50 p-3"
              >
                <span
                  className={`shrink-0 rounded-full border px-2 py-0.5 text-body-sm font-semibold ${
                    position.weight === "core"
                      ? "border-red-500/40 bg-red-500/10 text-red-300"
                      : "border-card-border text-muted"
                  }`}
                >
                  {position.weight}
                </span>
                <div className="flex-1">
                  <div className="text-body font-semibold">
                    {position.topic} <span className="text-muted">to</span>{" "}
                    <span className="text-primary">{position.stance}</span>
                  </div>
                  {position.note && <p className="text-body-sm text-muted">{position.note}</p>}
                </div>
                <button
                  type="button"
                  onClick={() => deletePosition(position.id)}
                  className="rounded-md border border-red-500/40 bg-red-500/10 px-2 py-1 text-body-sm font-semibold text-red-300 transition-colors hover:bg-red-500/20"
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}

        <div className="space-y-2 rounded-md border border-dashed border-card-border bg-background/40 p-3">
          <div className="text-body-sm font-semibold text-muted">Add new position</div>
          <div className="grid gap-2 sm:grid-cols-2">
            <input
              value={newTopic}
              onChange={(e) => dispatch({ type: "SET_NEW_TOPIC", value: e.target.value })}
              placeholder="Topic (e.g. Tax policy)"
              className="rounded-md border border-card-border bg-background px-3 py-2 text-body"
              maxLength={80}
            />
            <input
              value={newStance}
              onChange={(e) => dispatch({ type: "SET_NEW_STANCE", value: e.target.value })}
              placeholder="Stance (e.g. Cut and flatten)"
              className="rounded-md border border-card-border bg-background px-3 py-2 text-body"
              maxLength={80}
            />
          </div>
          <input
            value={newNote}
            onChange={(e) => dispatch({ type: "SET_NEW_NOTE", value: e.target.value })}
            placeholder="Optional one-line elaboration"
            className="w-full rounded-md border border-card-border bg-background px-3 py-2 text-body"
            maxLength={280}
          />
          <div className="flex items-center gap-2">
            <div className="flex gap-1">
              {(["secondary", "core"] as const).map((weight) => (
                <button
                  key={weight}
                  type="button"
                  onClick={() => dispatch({ type: "SET_NEW_WEIGHT", value: weight })}
                  className={`rounded-md border px-3 py-1.5 text-body-sm font-semibold transition-colors ${
                    newWeight === weight
                      ? "bg-primary text-primary-foreground border-transparent"
                      : "border-card-border text-muted hover:text-foreground"
                  }`}
                >
                  {weight}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={addPosition}
              disabled={!newTopic.trim() || !newStance.trim() || addingPosition}
              className="ml-auto rounded-md border border-primary/60 bg-primary/15 px-3 py-1.5 text-body-sm font-semibold text-primary transition-colors hover:bg-primary/25 disabled:opacity-50"
            >
              {addingPosition ? "Adding..." : "Add position"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
