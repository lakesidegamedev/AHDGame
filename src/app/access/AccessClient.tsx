"use client";

import { useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Label } from "@/components/ui/Label";
import type { CreatorSeatOffer } from "@/lib/creatorSeats/creatorSeat";
import { CreatorSeatPicker } from "./CreatorSeatPicker";

interface InviteCodeItem {
  code: string;
  shareUrl: string;
  maxUses: number;
  usesCount: number;
  available: boolean;
  revoked: boolean;
  claimedByCount: number;
  chainDepth: number;
}

interface AccessClientProps {
  signedIn: boolean;
  username?: string;
  gateEnabled: boolean;
  brokerSsoEnabled: boolean;
  granted: boolean;
  grantedBy?: string | null;
  hasCharacter?: boolean;
  initialCode: string;
  inviteCodes: InviteCodeItem[];
  creatorSeatOffer?: CreatorSeatOffer | null;
}

export function AccessClient({
  signedIn,
  username,
  gateEnabled,
  brokerSsoEnabled,
  granted: initialGranted,
  grantedBy: initialGrantedBy,
  hasCharacter = false,
  initialCode,
  inviteCodes: initialInviteCodes,
  creatorSeatOffer = null,
}: AccessClientProps) {
  const [code, setCode] = useState(initialCode);
  const [granted, setGranted] = useState(initialGranted);
  const [grantedBy, setGrantedBy] = useState<string | null>(initialGrantedBy ?? null);
  const [inviteCodes, setInviteCodes] = useState<InviteCodeItem[]>(initialInviteCodes);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const returnPath = initialCode ? `/access?code=${encodeURIComponent(initialCode)}` : "/access";
  const signInHref = brokerSsoEnabled
    ? `/api/auth/broker/login?returnTo=${encodeURIComponent(returnPath)}`
    : `/login?returnTo=${encodeURIComponent(returnPath)}`;

  const copyText = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((current) => (current === key ? null : current)), 2000);
    } catch {
      setError("Could not copy automatically. Select and copy the code manually.");
    }
  };

  const handleRedeem = async (event: React.FormEvent) => {
    event.preventDefault();
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/world-access/redeem", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        ok?: boolean;
        inviteCodes?: InviteCodeItem[];
        invitedBy?: string | null;
      };
      if (!res.ok) {
        setError(data.error || "Could not redeem that access code.");
        return;
      }
      setGranted(true);
      if (data.invitedBy) setGrantedBy(`invite:${data.invitedBy}`);
      if (Array.isArray(data.inviteCodes)) setInviteCodes(data.inviteCodes);
    } catch {
      setError("Network error while redeeming your code. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="mx-auto flex min-h-[calc(100svh-4rem)] max-w-2xl flex-col justify-center px-5 py-12">
      <div className="rounded-2xl border border-card-border bg-card p-6 shadow-sm sm:p-8">
        <p className="font-mono text-body-sm uppercase tracking-[0.16em] text-primary">
          A World Divided · 2027
        </p>
        <h1 className="mt-2 text-display font-semibold tracking-tight text-foreground">
          {!signedIn ? "Enter A World Divided" : granted ? "You are in" : "Redeem an access code"}
        </h1>

        {!signedIn ? (
          <div className="mt-4 space-y-5">
            <p className="text-body leading-relaxed text-muted">
              Sign in with your existing A House Divided account to join A World Divided (20
              playable nations, 28 macro-regions, hourly turns).
            </p>
            {initialCode && (
              <div className="rounded-lg border border-primary/30 bg-primary/10 px-4 py-3 text-body-sm">
                <span className="text-muted">Invite code ready: </span>
                <span className="font-mono font-semibold text-foreground">{initialCode}</span>
              </div>
            )}
            <a
              href={signInHref}
              className="inline-flex h-11 w-full items-center justify-center rounded-lg bg-primary px-5 text-body font-semibold text-primary-foreground transition-colors hover:bg-primary-dark"
            >
              Sign in with A House Divided
            </a>
          </div>
        ) : !granted ? (
          <form onSubmit={handleRedeem} className="mt-4 space-y-4">
            <p className="text-body leading-relaxed text-muted">
              Signed in as <span className="font-semibold text-foreground">{username}</span>. Enter
              a supporter access code or a friend&apos;s invite code. Once admitted, you will get
              your own single-use invite code to bring someone else in.
            </p>
            {error && (
              <div
                role="alert"
                className="rounded-lg border border-error/30 bg-error/10 px-4 py-3 text-body-sm text-error"
              >
                {error}
              </div>
            )}
            <div>
              <Label htmlFor="world-access-code">Access or invite code</Label>
              <Input
                id="world-access-code"
                type="text"
                autoComplete="off"
                required
                value={code}
                onChange={(event) => setCode(event.target.value.toUpperCase())}
                placeholder="WORLD-XXXX-XXXX"
                className="bg-card-muted font-mono uppercase tracking-wider"
              />
            </div>
            <Button type="submit" isLoading={loading} size="lg" className="w-full">
              Unlock Realpolitik Mode
            </Button>
          </form>
        ) : (
          <div className="mt-4 space-y-6">
            <p className="text-body leading-relaxed text-muted">
              Signed in as <span className="font-semibold text-foreground">{username}</span>.{" "}
              {gateEnabled
                ? "Your account has full access to the 2027 Realpolitik Mode test world (up to 2 characters in different nations)."
                : "Access gating is currently off for this server."}
              {grantedBy ? ` Admitted via ${grantedBy}.` : ""}
            </p>

            {error && (
              <div
                role="alert"
                className="rounded-lg border border-error/30 bg-error/10 px-4 py-3 text-body-sm text-error"
              >
                {error}
              </div>
            )}

            <div className="flex flex-wrap gap-3">
              <Link
                href={hasCharacter ? "/profile" : "/create-character"}
                className="inline-flex h-11 items-center justify-center rounded-lg bg-primary px-5 text-body font-semibold text-primary-foreground transition-colors hover:bg-primary-dark"
              >
                {hasCharacter ? "Go to your profile" : "Create your character"}
              </Link>
              <Link
                href="/world"
                className="inline-flex h-11 items-center justify-center rounded-lg border border-card-border bg-card px-5 text-body font-medium text-foreground transition-colors hover:bg-card-elevated"
              >
                Explore the map
              </Link>
            </div>

            {creatorSeatOffer && <CreatorSeatPicker code={initialCode} offer={creatorSeatOffer} />}

            {inviteCodes.length > 0 && (
              <div className="border-t border-card-border pt-6">
                <h2 className="text-heading font-semibold text-foreground">
                  Your personal invite code
                </h2>
                <p className="mt-1 text-body-sm text-muted">
                  Share this single-use code or link with another player. When they join, they
                  automatically get their own invite code to pass along.
                </p>
                <div className="mt-4 space-y-3">
                  {inviteCodes.map((invite) => (
                    <div
                      key={invite.code}
                      className="flex flex-col gap-3 rounded-xl border border-card-border bg-background/60 p-4 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-body-lg font-semibold tracking-wider text-foreground">
                            {invite.code}
                          </span>
                          <span
                            className={`rounded-full px-2 py-0.5 text-body-sm font-medium ${
                              invite.available
                                ? "bg-positive/15 text-positive"
                                : "bg-muted/20 text-muted"
                            }`}
                          >
                            {invite.revoked
                              ? "Revoked"
                              : invite.available
                                ? "Available (1 use)"
                                : "Claimed"}
                          </span>
                        </div>
                        <p className="mt-1 truncate font-mono text-body-sm text-muted">
                          {invite.shareUrl}
                        </p>
                      </div>
                      <div className="flex shrink-0 gap-2">
                        <button
                          type="button"
                          onClick={() => copyText(`code:${invite.code}`, invite.code)}
                          className="inline-flex h-9 items-center rounded-lg border border-card-border bg-card px-3 text-body-sm font-medium text-foreground transition-colors hover:bg-card-elevated"
                        >
                          {copiedKey === `code:${invite.code}` ? "Copied" : "Copy code"}
                        </button>
                        <button
                          type="button"
                          onClick={() => copyText(`link:${invite.code}`, invite.shareUrl)}
                          className="inline-flex h-9 items-center rounded-lg bg-primary px-3 text-body-sm font-semibold text-primary-foreground transition-colors hover:bg-primary-dark"
                        >
                          {copiedKey === `link:${invite.code}` ? "Copied" : "Copy link"}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
