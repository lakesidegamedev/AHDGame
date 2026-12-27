"use client";

/** Explains why a VPN-gated player cannot take game actions and how to get access. */
import { useEffect, useState } from "react";
import { useSignedIn } from "@/contexts/AuthDataContext";
import { COMMUNITY_DISCORD_URL } from "@/lib/communityLinks";

const POLL_INTERVAL_MS = 60_000;

export function VpnGateBanner() {
  const [gated, setGated] = useState(false);
  const signedIn = useSignedIn();

  useEffect(() => {
    if (!signedIn) return;
    let cancelled = false;
    async function load() {
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      try {
        const res = await fetch("/api/auth/vpn-status", { cache: "no-store" });
        if (!res.ok) return;
        const body = (await res.json()) as { gated?: boolean };
        if (!cancelled) setGated(body.gated === true);
      } catch {
        // Best-effort: the server still enforces the gate.
      }
    }
    const handleVisibility = () => {
      if (document.visibilityState === "visible") void load();
    };
    void load();
    const handle = setInterval(load, POLL_INTERVAL_MS);
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      cancelled = true;
      clearInterval(handle);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [signedIn]);

  if (!signedIn || !gated) return null;

  return (
    <div className="border-b border-warning/40 bg-warning text-background" role="alert">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-2">
        <p className="text-body">
          <span className="font-semibold">You&apos;re connected through a VPN.</span> Turn it off to
          play. If you need a VPN, open a ticket on Discord to ask for VPN access.
        </p>
        <a
          href={COMMUNITY_DISCORD_URL}
          target="_blank"
          rel="noreferrer"
          className="rounded bg-background/15 px-3 py-1 text-body-sm font-medium hover:bg-background/25"
        >
          Request VPN access
        </a>
      </div>
    </div>
  );
}
