"use client";

import { useEffect, useState } from "react";
import Image from "next/image";
import { useTranslations } from "next-intl";
import { MessageBanner, SpinnerIcon } from "./shared";
import { bypassNextImageOptimization } from "@/lib/images/bypassImageOptimization";
import { apiErrorText } from "@/lib/errors/catalog";

function getDiscordAvatarUrl(discordId: string, avatarHash: string | null | undefined): string {
  if (avatarHash) {
    return `https://cdn.discordapp.com/avatars/${discordId}/${avatarHash}.png`;
  }
  const defaultIndex = Number(BigInt(discordId) % BigInt(5));
  return `https://cdn.discordapp.com/embed/avatars/${defaultIndex}.png`;
}

interface CharacterData {
  discordId?: string;
  discordUsername?: string;
  discordAvatar?: string;
  googleId?: string;
  googleEmail?: string;
  googleName?: string;
  googleAvatar?: string;
  appleId?: string;
  appleEmail?: string;
}

interface Props {
  expectedUserId?: string;
  character: CharacterData;
  onCharacterUpdate: (updates: Partial<CharacterData>) => void;
}

function ProviderCard({
  provider,
  isLinked,
  avatarUrl,
  displayName,
  subtitle,
  linkUrl,
  unlinkUrl,
  brandColor,
  icon,
  onUnlink,
  unlinkBlockedReason,
  expectedUserId,
}: {
  provider: string;
  isLinked: boolean;
  avatarUrl: string | null;
  displayName?: string;
  subtitle: string;
  linkUrl: string;
  unlinkUrl: string;
  brandColor: string;
  icon: React.ReactNode;
  onUnlink: () => void;
  unlinkBlockedReason?: string;
  expectedUserId?: string;
}) {
  const t = useTranslations("settings");
  const [unlinking, setUnlinking] = useState(false);
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);

  const handleUnlink = async () => {
    if (unlinkBlockedReason) return;
    setUnlinking(true);
    setMsg(null);
    try {
      const res = await fetch(unlinkUrl, { method: "POST" });
      if (res.ok) {
        onUnlink();
        setMsg({ text: t("identity.unlinked", { provider }), ok: true });
      } else {
        const data = await res.json();
        setMsg({ text: apiErrorText(data, t("identity.unlinkFailed")), ok: false });
      }
    } catch {
      setMsg({ text: t("common.networkError"), ok: false });
    } finally {
      setUnlinking(false);
      setTimeout(() => setMsg(null), 3000);
    }
  };

  return (
    <div className="space-y-3">
      {isLinked ? (
        <div className="flex items-center gap-4 p-4 rounded-xl border border-card-border bg-card-elevated">
          {avatarUrl && (
            <Image
              src={avatarUrl}
              alt={t("identity.avatarAlt", { provider })}
              width={48}
              height={48}
              className="rounded-lg"
              unoptimized={bypassNextImageOptimization(avatarUrl)}
            />
          )}
          <div className="flex-1">
            <p className="text-body font-medium text-foreground">{displayName}</p>
            <p className="text-body-sm text-muted">{subtitle}</p>
          </div>
          <button
            onClick={handleUnlink}
            disabled={unlinking || !!unlinkBlockedReason}
            title={unlinkBlockedReason}
            className="rounded-xl bg-error/10 border border-error/20 px-4 py-2 text-body font-medium text-error transition-colors hover:bg-error/20 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {unlinking ? (
              <span className="flex items-center gap-2">
                <SpinnerIcon />
                {t("identity.unlinking")}
              </span>
            ) : (
              t("identity.unlink")
            )}
          </button>
        </div>
      ) : (
        <form action={linkUrl} method="GET" className="inline-block">
          {expectedUserId && <input type="hidden" name="expectedUserId" value={expectedUserId} />}
          <button
            type="submit"
            className={`inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-body font-medium text-white transition-colors ${brandColor}`}
          >
            {icon}
            {t("identity.link", { provider })}
          </button>
        </form>
      )}
      {isLinked && unlinkBlockedReason && (
        <p className="text-body text-muted" role="status">
          {unlinkBlockedReason}
        </p>
      )}
      {msg && <MessageBanner ok={msg.ok} text={msg.text} onDismiss={() => setMsg(null)} />}
    </div>
  );
}

const DiscordIcon = (
  <svg className="h-5 w-5" viewBox="0 0 24 24" fill="currentColor">
    <path d="M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028 14.09 14.09 0 0 0 1.226-1.994.076.076 0 0 0-.041-.106 13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.03zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z" />
  </svg>
);

const GoogleIcon = (
  <svg className="h-5 w-5" viewBox="0 0 24 24">
    <path
      d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z"
      fill="#4285F4"
    />
    <path
      d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
      fill="#34A853"
    />
    <path
      d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
      fill="#FBBC05"
    />
    <path
      d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
      fill="#EA4335"
    />
  </svg>
);

const AppleIcon = (
  <svg className="h-5 w-5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M16.365 1.43c0 1.14-.493 2.27-1.177 3.08-.744.9-1.99 1.57-2.987 1.57-.12 0-.23-.02-.3-.03-.01-.06-.04-.22-.04-.39 0-1.15.572-2.27 1.206-2.98.804-.94 2.142-1.64 3.248-1.68.03.13.05.28.05.43zm4.565 15.71c-.03.07-.463 1.58-1.518 3.12-.945 1.34-1.94 2.71-3.43 2.71-1.517 0-1.9-.88-3.63-.88-1.698 0-2.302.91-3.67.91-1.377 0-2.332-1.26-3.428-2.8-1.287-1.82-2.323-4.63-2.323-7.28 0-4.28 2.797-6.55 5.552-6.55 1.448 0 2.675.95 3.6.95.865 0 2.222-1.01 3.902-1.01.613 0 2.886.06 4.374 2.19-.13.09-2.383 1.37-2.383 4.19 0 3.26 2.854 4.42 2.955 4.45z" />
  </svg>
);

interface RoleCharacterOption {
  id: string;
  name: string;
  countryId: string;
  isFirst: boolean;
}

export function IdentitySection({ character, onCharacterUpdate, expectedUserId }: Props) {
  const t = useTranslations("settings");
  const [discordRequired, setDiscordRequired] = useState<boolean | null>(null);
  const [requirementLoadFailed, setRequirementLoadFailed] = useState(false);
  const [roleCharacters, setRoleCharacters] = useState<RoleCharacterOption[]>([]);
  const [rolePreference, setRolePreference] = useState<string | null>(null);
  const [roleSaving, setRoleSaving] = useState(false);
  const [roleMsg, setRoleMsg] = useState<{ text: string; ok: boolean } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/auth/signup-methods", { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("Discord requirement lookup failed");
        const data = await response.json();
        setDiscordRequired(data.discordLinkRequired === true);
      })
      .catch((error: unknown) => {
        if (error instanceof Error && error.name === "AbortError") return;
        setRequirementLoadFailed(true);
      });
    return () => controller.abort();
  }, []);
  useEffect(() => {
    if (!character.discordId) return;
    const controller = new AbortController();
    fetch("/api/settings/discord-role-character", {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) return;
        const data = await response.json();
        if (Array.isArray(data.characters)) setRoleCharacters(data.characters);
        setRolePreference(
          typeof data.discordRoleCharacterId === "string" ? data.discordRoleCharacterId : null
        );
      })
      .catch((error: unknown) => {
        if (error instanceof Error && error.name === "AbortError") return;
      });
    return () => controller.abort();
  }, [character.discordId]);

  const handleRolePreferenceChange = async (value: string) => {
    const nextCharacterId = value || null;
    setRoleSaving(true);
    setRoleMsg(null);
    try {
      const res = await fetch("/api/settings/discord-role-character", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ characterId: nextCharacterId }),
      });
      if (res.ok) {
        setRolePreference(nextCharacterId);
        setRoleMsg({ text: t("identity.discordRoleProfileSaved"), ok: true });
      } else {
        const data = await res.json();
        setRoleMsg({
          text: apiErrorText(data, t("identity.discordRoleProfileSaveFailed")),
          ok: false,
        });
      }
    } catch {
      setRoleMsg({ text: t("common.networkError"), ok: false });
    } finally {
      setRoleSaving(false);
    }
  };
  const discordAvatarUrl = character.discordId
    ? getDiscordAvatarUrl(character.discordId, character.discordAvatar ?? null)
    : null;
  const showRoleProfileSelector =
    !!character.discordId && (roleCharacters.length > 1 || rolePreference !== null);

  return (
    <>
      <p className="text-body text-muted mb-6">{t("identity.intro")}</p>

      <div className="space-y-4">
        {/* Google — in development, show disabled card */}
        <div className="flex items-center gap-4 p-4 rounded-xl border border-card-border/50 bg-card opacity-60">
          <div className="flex h-12 w-12 items-center justify-center rounded-full bg-card-muted border border-card-border">
            {GoogleIcon}
          </div>
          <div className="flex-1">
            <div className="flex items-center gap-2">
              <p className="text-body font-medium text-muted">Google</p>
              <span className="rounded-full bg-warning/20 border border-warning/30 px-2 py-0.5 text-body-sm font-semibold text-warning">
                {t("identity.comingSoon")}
              </span>
            </div>
            <p className="text-body-sm text-muted/70">{t("identity.googleDev")}</p>
          </div>
        </div>

        <ProviderCard
          provider="Discord"
          isLinked={!!character.discordId}
          avatarUrl={discordAvatarUrl}
          displayName={character.discordUsername}
          subtitle={t("identity.discordLinked")}
          linkUrl="/api/auth/discord"
          expectedUserId={expectedUserId}
          unlinkUrl="/api/auth/discord/unlink"
          unlinkBlockedReason={
            requirementLoadFailed
              ? t("identity.discordRequirementFailed")
              : discordRequired === null
                ? t("identity.discordRequirementLoading")
                : discordRequired && !character.appleId?.trim()
                  ? t("identity.discordUnlinkRequired")
                  : undefined
          }
          brandColor="bg-[#5865F2] hover:bg-[#4752C4]"
          icon={DiscordIcon}
          onUnlink={() => {
            setRoleCharacters([]);
            setRolePreference(null);
            onCharacterUpdate({
              discordId: undefined,
              discordUsername: undefined,
              discordAvatar: undefined,
            });
          }}
        />

        {showRoleProfileSelector && (
          <div className="p-4 rounded-xl border border-card-border bg-card-elevated space-y-2">
            <label
              htmlFor="discord-role-profile"
              className="block text-body font-medium text-foreground"
            >
              {t("identity.discordRoleProfileLabel")}
            </label>
            <p className="text-body-sm text-muted">{t("identity.discordRoleProfileDescription")}</p>
            <select
              id="discord-role-profile"
              value={rolePreference ?? ""}
              disabled={roleSaving}
              onChange={(event) => void handleRolePreferenceChange(event.target.value)}
              className="w-full rounded-lg border border-card-border bg-card px-3 py-2 text-body text-foreground focus:outline-none focus:ring-2 focus:ring-accent disabled:opacity-50"
            >
              <option value="">{t("identity.discordRoleProfileDefault")}</option>
              {roleCharacters.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.name} ({option.countryId})
                </option>
              ))}
            </select>
            {roleMsg && (
              <MessageBanner
                ok={roleMsg.ok}
                text={roleMsg.text}
                onDismiss={() => setRoleMsg(null)}
              />
            )}
          </div>
        )}

        <ProviderCard
          provider="Apple"
          isLinked={!!character.appleId}
          avatarUrl={null}
          displayName={character.appleEmail}
          subtitle={t("identity.appleLinked")}
          linkUrl="/api/auth/apple"
          unlinkUrl="/api/auth/apple/unlink"
          brandColor="bg-black hover:bg-black/85"
          icon={AppleIcon}
          onUnlink={() => onCharacterUpdate({ appleId: undefined, appleEmail: undefined })}
        />
      </div>
    </>
  );
}
