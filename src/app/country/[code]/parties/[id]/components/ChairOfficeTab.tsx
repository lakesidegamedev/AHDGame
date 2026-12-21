"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { PartyLogo } from "@/components/PartyLogo";
import { PartyRegimeBadge } from "@/components/parties/PartyRegimeBadge";
import { GameMonthTime } from "@/components/time/GameMonthTime";
import { getMessageStyle } from "@/lib/utils/formattersCore";
import { partyApiUrl } from "@/lib/urls";
import { getPartyRoleLabel } from "@/lib/parties/partyRoleLabels";
import type {
  CommitteeData,
  PartyData,
  PartyMember,
} from "../../../../../../lib/parties/dto/partyView";
import { UPLOAD_IMAGE_HINTS } from "@/lib/constants/uploadImageHints";
import { normalizeDiscordInviteUrl } from "@/lib/discord/invite";
import { PARTY_PURGE_ENABLED, PURGE_COOLDOWN_TURNS } from "@/lib/constants/partyActions";
import {
  computeChairPurgeCosts,
  EXPULSION_REASON_MAX_LENGTH,
} from "@/lib/parties/rules/memberExpulsion";
import { PriorityRegionCard } from "./PriorityRegionCard";
import { PartyCampaignersCard } from "./PartyCampaignersCard";
import { MembershipModeCard } from "./MembershipModeCard";
import { BulkStateOrgControl } from "./BulkStateOrgControl";
import { HuListVacanciesCard } from "./HuListVacanciesCard";
import { PartyLeadershipTitlesControl } from "./PartyLeadershipTitlesControl";
import { PartyCommitteeTitlesControl } from "./PartyCommitteeTitlesControl";
import { apiErrorText } from "@/lib/errors/catalog";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";

interface ChairOfficeTabProps {
  party: PartyData;
  countryId: string;
  characterId: string;
  committeeMembers?: CommitteeData["committeeMembers"];
  onUpdate: () => void;
}

export function ChairOfficeTab({
  party,
  countryId,
  characterId,
  committeeMembers,
  onUpdate,
}: ChairOfficeTabProps) {
  const tExpel = useTranslations("parties.expulsion");
  const [color, setColor] = useState(party.color);
  const [discordInviteUrl, setDiscordInviteUrl] = useState(party.discordInviteUrl ?? "");
  const [savingColor, setSavingColor] = useState(false);
  const [savingDiscordLink, setSavingDiscordLink] = useState(false);
  const [savingAbstention, setSavingAbstention] = useState(false);
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const [msg, setMsg] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [showPurgeModal, setShowPurgeModal] = useState(false);
  const [selectedMemberId, setSelectedMemberId] = useState("");
  const [purgeReason, setPurgeReason] = useState("");
  const [purging, setPurging] = useState(false);
  const [purgeMsg, setPurgeMsg] = useState("");
  const [unbanningId, setUnbanningId] = useState<string | null>(null);
  const [banMsg, setBanMsg] = useState("");

  async function changeLegislativeAbstention() {
    setSavingAbstention(true);
    setMsg("");
    try {
      const response = await fetch(`${partyApiUrl(countryId, party.id)}/settings`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ legislativeAbstention: !party.legislativeAbstention }),
      });
      if (response.ok) onUpdate();
      else setMsg(apiErrorText(await response.json(), "Could not update legislative abstention."));
    } catch {
      setMsg("Could not update legislative abstention.");
    } finally {
      setSavingAbstention(false);
    }
  }

  useEffect(() => {
    setColor(party.color);
    setDiscordInviteUrl(party.discordInviteUrl ?? "");
  }, [party.color, party.discordInviteUrl]);

  const currentDiscordInviteUrl = party.discordInviteUrl?.trim() ?? "";
  const trimmedDiscordInviteUrl = discordInviteUrl.trim();
  const normalizedDiscordInviteUrl = normalizeDiscordInviteUrl(trimmedDiscordInviteUrl);
  const normalizedCurrentDiscordInviteUrl = normalizeDiscordInviteUrl(party.discordInviteUrl);
  const hasDiscordValidationError = !!trimmedDiscordInviteUrl && !normalizedDiscordInviteUrl;
  const hasLegacyInvalidDiscordInvite =
    !!currentDiscordInviteUrl && !normalizedCurrentDiscordInviteUrl;
  const hasDiscordInviteChanged = hasLegacyInvalidDiscordInvite
    ? trimmedDiscordInviteUrl !== currentDiscordInviteUrl
    : (normalizedDiscordInviteUrl ?? "") !== (normalizedCurrentDiscordInviteUrl ?? "");

  const purgeableMembers: PartyMember[] = useMemo(() => {
    const committeeIdSet = new Set(party.committeeIds);
    return party.members.filter(
      (m) =>
        !m.isNPP &&
        m.id !== party.chair?.id &&
        m.id !== party.viceChair?.id &&
        m.id !== party.treasurer?.id &&
        !committeeIdSet.has(m.id) &&
        m.id !== characterId
    );
  }, [
    party.members,
    party.chair,
    party.viceChair,
    party.treasurer,
    party.committeeIds,
    characterId,
  ]);

  const selectedMember = purgeableMembers.find((m) => m.id === selectedMemberId);
  const purgeCosts = computeChairPurgeCosts({
    currentTurn: party.currentTurn ?? 0,
    lastPurgeAtTurn: party.lastPurgeAtTurn,
    purgeCount: party.purgeCount,
    targetPartyInfluence: selectedMember?.partyInfluence,
  });
  const purgeEnabled = party.partyPurgeEnabled ?? PARTY_PURGE_ENABLED;
  const purgeCooldownActive = party.currentTurn !== undefined && purgeCosts.cooldownActive;
  const purgeTurnsRemaining = purgeCooldownActive ? purgeCosts.turnsRemaining : 0;
  const influenceCost = selectedMember ? purgeCosts.influenceCost : 0;
  const expelledMembers = party.expelledMembers ?? [];

  const handleColorSave = async () => {
    if (color === party.color) return;

    setSavingColor(true);
    setMsg("");

    try {
      const res = await fetch(`${partyApiUrl(countryId, party.id)}/settings`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ color }),
      });

      const data = await res.json();
      if (res.ok) {
        setMsg("✓ Color updated successfully");
        onUpdate();
      } else {
        setMsg(`✗ ${apiErrorText(data, "Request failed")}`);
      }
    } catch {
      setMsg("✗ Network error");
    } finally {
      setSavingColor(false);
    }
  };

  const handleDiscordLinkSave = async () => {
    if (!hasDiscordInviteChanged) return;
    if (hasDiscordValidationError) {
      setMsg("✗ Discord link must be a valid Discord invite URL");
      return;
    }

    setSavingDiscordLink(true);
    setMsg("");

    try {
      const res = await fetch(`${partyApiUrl(countryId, party.id)}/settings`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ discordInviteUrl: normalizedDiscordInviteUrl }),
      });

      const data = await res.json();
      if (res.ok) {
        setMsg(
          normalizedDiscordInviteUrl
            ? "✓ Discord link updated successfully"
            : "✓ Discord link cleared"
        );
        onUpdate();
      } else {
        setMsg(`✗ ${apiErrorText(data, "Request failed")}`);
      }
    } catch {
      setMsg("✗ Network error");
    } finally {
      setSavingDiscordLink(false);
    }
  };

  const handleLogoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const allowedTypes = ["image/jpeg", "image/png", "image/webp", "image/gif", "image/svg+xml"];
    if (!allowedTypes.includes(file.type)) {
      setMsg("✗ Only JPEG, PNG, WebP, GIF, and SVG images are allowed.");
      return;
    }

    if (file.size > 2 * 1024 * 1024) {
      setMsg("✗ File must be under 2 MB.");
      return;
    }

    setUploadingLogo(true);
    setMsg("");

    try {
      const formData = new FormData();
      formData.append("file", file);
      formData.append("partyId", party.id);
      formData.append("country", countryId.toLowerCase());

      const res = await fetch("/api/upload/party-logo", {
        method: "POST",
        body: formData,
      });

      const data = await res.json();
      if (res.ok) {
        setMsg("✓ Logo uploaded successfully");
        onUpdate();
      } else {
        setMsg(`✗ ${apiErrorText(data, "Request failed")}`);
      }
    } catch {
      setMsg("✗ Network error");
    } finally {
      setUploadingLogo(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    }
  };

  const handlePurge = async () => {
    if (!selectedMemberId || purging) return;
    setPurging(true);
    setPurgeMsg("");
    try {
      const trimmedReason = purgeReason.trim();
      const res = await fetch(`${partyApiUrl(countryId, party.id)}/purge`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          characterId: selectedMemberId,
          ...(trimmedReason ? { reason: trimmedReason } : {}),
        }),
      });
      const data = await res.json();
      if (res.ok) {
        setShowPurgeModal(false);
        setSelectedMemberId("");
        setPurgeReason("");
        setPurgeMsg("");
        setMsg(`✓ ${tExpel("purgeSuccess")}`);
        onUpdate();
      } else {
        setPurgeMsg(`✗ ${apiErrorText(data, "Request failed")}`);
        // Cooldown became active between page load and submit — refresh so button reflects it
        if (res.status === 429) onUpdate();
      }
    } catch {
      setPurgeMsg("✗ Network error");
    } finally {
      setPurging(false);
    }
  };

  const handleUnban = async (targetCharacterId: string) => {
    if (unbanningId) return;
    setUnbanningId(targetCharacterId);
    setBanMsg("");
    try {
      const res = await fetch(`${partyApiUrl(countryId, party.id)}/purge`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ characterId: targetCharacterId }),
      });
      const data = await res.json();
      if (res.ok) {
        setBanMsg(`✓ ${data.message}`);
        onUpdate();
      } else {
        setBanMsg(`✗ ${apiErrorText(data, "Request failed")}`);
      }
    } catch {
      setBanMsg("✗ Network error");
    } finally {
      setUnbanningId(null);
    }
  };

  return (
    <>
      <div className="space-y-6">
        {countryHasFeature("huUi", countryId.toUpperCase()) && (
          <HuListVacanciesCard partyId={party.id} onUpdate={onUpdate} />
        )}
        <div className="rounded-xl border border-card-border bg-card p-6">
          <h2 className="text-heading font-semibold mb-4">Chair office</h2>
          <p className="text-body text-muted mb-6">
            {`As ${getPartyRoleLabel(countryId, "chair", party.leadershipTitles)}, you can customize your party's titles and appearance. Changes appear across party views.`}
          </p>

          {msg && (
            <div className={`mb-4 rounded-lg p-3 text-body ${getMessageStyle(msg)}`}>{msg}</div>
          )}

          <PartyLeadershipTitlesControl
            key={JSON.stringify(party.leadershipTitles ?? {})}
            partyId={party.id}
            countryId={countryId}
            leadershipTitles={party.leadershipTitles}
            onUpdate={onUpdate}
          />

          <PartyCommitteeTitlesControl
            key={JSON.stringify(party.committeeTitles ?? {})}
            partyId={party.id}
            countryId={countryId}
            titles={party.committeeTitles}
            members={committeeMembers}
            onUpdate={onUpdate}
          />

          {/* Party Logo */}
          <div className="space-y-4 mb-8">
            <h3 className="text-body-lg font-semibold text-muted">Party logo</h3>
            <div className="flex items-center gap-6">
              <div className="shrink-0">
                <PartyLogo
                  partyId={party.id}
                  partyColor={party.color}
                  logoUrl={party.logoUrl}
                  countryId={party.countryId}
                  size="h-16 w-16"
                  className="border-4 border-foreground/20 bg-foreground/10 rounded-full"
                />
              </div>
              <div className="flex-1 space-y-2">
                <p className="text-body text-muted">
                  Upload a logo for your party. {UPLOAD_IMAGE_HINTS.partyLogo.short}. Supports JPEG,
                  PNG, WebP, GIF, and SVG formats.
                </p>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/gif,image/svg+xml"
                  onChange={handleLogoUpload}
                  disabled={uploadingLogo}
                  className="hidden"
                  id="logo-upload"
                />
                <button
                  onClick={() => fileInputRef.current?.click()}
                  disabled={uploadingLogo}
                  className="rounded-lg border border-primary/40 bg-primary/10 px-4 py-2 text-body font-medium text-primary hover:bg-primary/20 disabled:opacity-50"
                >
                  {uploadingLogo ? "Uploading..." : party.logoUrl ? "Change logo" : "Upload logo"}
                </button>
              </div>
            </div>
          </div>

          {/* Party Color */}
          <div className="space-y-4">
            <h3 className="text-body-lg font-semibold text-muted">Party color</h3>
            <div className="flex items-center gap-4">
              <div className="flex items-center gap-3">
                <input
                  type="color"
                  value={color}
                  onChange={(e) => setColor(e.target.value)}
                  className="h-10 w-14 cursor-pointer rounded border border-card-border bg-transparent"
                />
                <input
                  type="text"
                  value={color}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (/^#[0-9A-Fa-f]{0,6}$/.test(val)) {
                      setColor(val);
                    }
                  }}
                  placeholder="#FF5733"
                  className="w-24 rounded-lg border border-card-border bg-card px-3 py-2 text-body font-mono"
                />
              </div>
              <button
                onClick={handleColorSave}
                disabled={savingColor || color === party.color || !/^#[0-9A-Fa-f]{6}$/.test(color)}
                className="rounded-lg border border-primary/40 bg-primary/10 px-4 py-2 text-body font-medium text-primary hover:bg-primary/20 disabled:opacity-50"
              >
                {savingColor ? "Saving..." : "Save color"}
              </button>
            </div>
            <p className="text-body-sm text-muted">
              Enter a valid hex color code (e.g., #FF5733). This color will be used in party chips,
              charts, and throughout the site.
            </p>
          </div>

          {/* Discord Link */}
          <div className="mt-8 space-y-4 border-t border-card-border pt-6">
            <h3 className="text-body-lg font-semibold text-muted">Party Discord</h3>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
              <input
                type="url"
                value={discordInviteUrl}
                onChange={(e) => setDiscordInviteUrl(e.target.value)}
                placeholder="https://discord.gg/your-invite"
                aria-invalid={hasDiscordValidationError}
                className={`flex-1 rounded-lg border bg-card px-3 py-2 text-body ${
                  hasDiscordValidationError ? "border-error/60" : "border-card-border"
                }`}
              />
              <button
                onClick={handleDiscordLinkSave}
                disabled={
                  savingDiscordLink || !hasDiscordInviteChanged || hasDiscordValidationError
                }
                className="rounded-lg border border-secondary/40 bg-secondary/10 px-4 py-2 text-body font-medium text-secondary hover:bg-secondary/20 disabled:opacity-50"
              >
                {savingDiscordLink
                  ? "Saving..."
                  : trimmedDiscordInviteUrl
                    ? "Save link"
                    : party.discordInviteUrl
                      ? "Clear link"
                      : "Save link"}
              </button>
            </div>
            <p
              className={`text-body-sm ${hasDiscordValidationError ? "text-error" : "text-muted"}`}
            >
              {hasDiscordValidationError
                ? "Enter a valid Discord invite URL such as https://discord.gg/your-invite or https://discord.com/invite/your-invite."
                : "Add your party's Discord invite link here. This is shown on the national parties page and only supports Discord invite URLs."}
            </p>
          </div>

          {/* Preview */}
          <div className="mt-8 pt-6 border-t border-card-border">
            <h3 className="text-body-lg font-semibold text-muted mb-4">Preview</h3>
            <div className="flex items-center gap-4 p-4 rounded-lg bg-background border border-card-border">
              <PartyLogo
                partyId={party.id}
                partyColor={color}
                logoUrl={party.logoUrl}
                countryId={party.countryId}
                size="h-10 w-10"
                className="rounded-full"
              />
              <div className="flex items-center gap-2">
                <span className="font-semibold">{party.name}</span>
                <span
                  className="text-body-sm font-medium px-2 py-0.5 rounded-full"
                  style={{ backgroundColor: `${color}20`, color: color }}
                >
                  {party.abbreviation}
                </span>
                <PartyRegimeBadge regimeStatus={party.regimeStatus} />
              </div>
            </div>
          </div>

          {/* Purge Member */}
          {purgeEnabled && (
            <div className="mt-8 pt-6 border-t border-card-border">
              <h3 className="text-body-lg font-semibold text-muted mb-2">
                {tExpel("purgeHeading")}
              </h3>
              <p className="text-body-sm text-muted mb-4">
                {tExpel("purgeDescription", {
                  infamy: purgeCosts.infamyCost,
                  cooldown: PURGE_COOLDOWN_TURNS,
                })}
              </p>
              <button
                onClick={() => {
                  setSelectedMemberId("");
                  setPurgeReason("");
                  setPurgeMsg("");
                  setShowPurgeModal(true);
                }}
                disabled={purgeCooldownActive || purgeableMembers.length === 0}
                className="rounded-lg border border-error/40 bg-error/10 px-4 py-2 text-body font-medium text-error hover:bg-error/20 disabled:opacity-50"
              >
                {purgeCooldownActive
                  ? tExpel("purgeCooldownButton", { turns: purgeTurnsRemaining })
                  : tExpel("purgeButton")}
              </button>
              {purgeableMembers.length === 0 && !purgeCooldownActive && (
                <p className="mt-2 text-body-sm text-muted">{tExpel("noEligibleMembers")}</p>
              )}
            </div>
          )}
        </div>

        <PartyCampaignersCard party={party} countryCode={countryId} onUpdate={onUpdate} />

        <MembershipModeCard party={party} countryCode={countryId} onUpdate={onUpdate} />
        <section className="space-y-2 rounded-lg border border-card-border p-4">
          <h3 className="font-semibold">Legislative abstention</h3>
          <p className="text-body-sm text-muted">
            Leave newly won national legislative seats vacant. Current members serve out their
            terms.
          </p>
          <button
            type="button"
            className="rounded border border-card-border px-3 py-2 text-body-sm"
            aria-pressed={party.legislativeAbstention ?? false}
            disabled={savingAbstention}
            onClick={() => void changeLegislativeAbstention()}
          >
            {party.legislativeAbstention
              ? "End legislative abstention"
              : "Adopt legislative abstention"}
          </button>
        </section>

        {/* Banned Members */}
        <div className="rounded-xl border border-card-border bg-card p-6">
          <div className="mb-4 flex items-baseline justify-between gap-3">
            <h2 className="text-heading font-semibold">
              {tExpel("bannedHeading")}{" "}
              {expelledMembers.length > 0 && `(${expelledMembers.length})`}
            </h2>
            <span className="text-body-sm text-muted">{tExpel("bannedSubtitle")}</span>
          </div>

          {banMsg && (
            <div className={`mb-4 rounded-lg p-3 text-body ${getMessageStyle(banMsg)}`}>
              {banMsg}
            </div>
          )}

          {expelledMembers.length === 0 ? (
            <p className="text-body text-muted italic">{tExpel("bannedEmpty")}</p>
          ) : (
            <div className="space-y-2">
              {expelledMembers.map((entry) => (
                <div
                  key={entry.characterId}
                  className="flex flex-col gap-3 rounded-lg border border-card-border bg-background p-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Link
                        href={`/character/${entry.characterId}`}
                        className="text-body font-medium text-foreground hover:text-primary hover:underline"
                      >
                        {entry.characterName}
                      </Link>
                      <span className="rounded-full border border-card-border px-2 py-0.5 text-body-sm text-muted">
                        {entry.method === "committee"
                          ? tExpel("methodCommittee")
                          : tExpel("methodPurge")}
                      </span>
                    </div>
                    <div className="mt-0.5 text-body-sm text-muted">
                      {tExpel("expelledTurn", { turn: entry.expelledAtTurn })} (
                      <GameMonthTime value={entry.expelledAt} />)
                    </div>
                    {entry.reason && (
                      <div className="mt-1 text-body-sm text-muted">
                        {tExpel("reasonPrefix", { reason: entry.reason })}
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => handleUnban(entry.characterId)}
                    disabled={unbanningId !== null}
                    className="w-fit shrink-0 rounded-lg border border-card-border px-3 py-1.5 text-body-sm font-medium text-foreground hover:bg-card-elevated transition-colors disabled:opacity-50"
                  >
                    {unbanningId === entry.characterId ? tExpel("liftingBan") : tExpel("liftBan")}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        <BulkStateOrgControl countryCode={countryId} partyId={party.id} onApplied={onUpdate} />

        <PriorityRegionCard party={party} countryCode={countryId} />
      </div>

      {/* Purge Modal */}
      {purgeEnabled && showPurgeModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowPurgeModal(false);
          }}
        >
          <div className="w-full max-w-md rounded-xl border border-card-border bg-card p-6 shadow-xl">
            <h2 className="text-heading font-bold mb-1">{tExpel("purgeModalTitle")}</h2>
            <p className="text-body text-muted mb-5">
              {tExpel("purgeModalDescription", { cooldown: PURGE_COOLDOWN_TURNS })}
            </p>

            <label className="block text-body-sm font-semibold text-muted mb-1">
              {tExpel("selectMemberLabel")}
            </label>
            <select
              value={selectedMemberId}
              onChange={(e) => setSelectedMemberId(e.target.value)}
              className="w-full rounded-lg border border-card-border bg-background px-3 py-2 text-body mb-4"
            >
              <option value="">{tExpel("selectMemberPlaceholder")}</option>
              {purgeableMembers.map((m) => (
                <option key={m.id} value={m.id}>
                  {tExpel("memberOptionInfluence", {
                    name: m.name,
                    influence: (m.partyInfluence ?? 0).toFixed(1),
                  })}
                </option>
              ))}
            </select>

            <label className="block text-body-sm font-semibold text-muted mb-1">
              {tExpel("reasonLabel")}
            </label>
            <input
              type="text"
              value={purgeReason}
              onChange={(e) => setPurgeReason(e.target.value)}
              maxLength={EXPULSION_REASON_MAX_LENGTH}
              placeholder={tExpel("purgeReasonPlaceholder")}
              className="w-full rounded-lg border border-card-border bg-background px-3 py-2 text-body mb-4"
            />

            {selectedMember && (
              <div className="mb-4 rounded-lg border border-error/30 bg-error/5 p-3 text-body">
                <p className="font-medium text-error mb-1">{tExpel("costHeading")}</p>
                <ul className="text-body-sm text-muted space-y-0.5">
                  <li>{tExpel("costInfamy", { infamy: purgeCosts.infamyCost })}</li>
                  <li>
                    {influenceCost > 0
                      ? tExpel("costInfluence", { influence: influenceCost })
                      : tExpel("costNoInfluence")}
                  </li>
                </ul>
              </div>
            )}

            {purgeMsg && (
              <div className={`mb-4 rounded-lg p-3 text-body ${getMessageStyle(purgeMsg)}`}>
                {purgeMsg}
              </div>
            )}

            <div className="flex gap-3 justify-end">
              <button
                onClick={() => setShowPurgeModal(false)}
                disabled={purging}
                className="rounded-lg border border-card-border px-4 py-2 text-body hover:bg-card-elevated disabled:opacity-50"
              >
                {tExpel("cancel")}
              </button>
              <button
                onClick={handlePurge}
                disabled={!selectedMemberId || purging}
                className="rounded-lg border border-error/40 bg-error/10 px-4 py-2 text-body font-medium text-error hover:bg-error/20 disabled:opacity-50"
              >
                {purging
                  ? tExpel("expelling")
                  : selectedMember
                    ? tExpel("purgeNamed", { name: selectedMember.name })
                    : tExpel("purgeButton")}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
