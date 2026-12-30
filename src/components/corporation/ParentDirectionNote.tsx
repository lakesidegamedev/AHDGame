"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import type { CorporationDetail } from "./CorporationPageTypes";
import { useState } from "react";
import { apiErrorText } from "@/lib/errors/catalog";
import {
  PARENT_DIRECTED_PRICING_PROTECTION_TURNS,
  PARENT_DIRECTED_STRATEGY_PROTECTION_TURNS,
} from "@/lib/constants/sectorStrategyTypes";

const RenameCorporationSection = dynamic(
  () => import("./ceo/RenameCorporationSection").then((m) => m.RenameCorporationSection),
  { ssr: false }
);

interface ParentDirectionNoteProps {
  corpId: string;
  corporation: CorporationDetail;
  parent: { _id: string; sequentialId?: number; name: string };
  onRefresh: () => void;
}

/**
 * Shown to the controlling parent's CEO on an AI-run subsidiary: names the
 * parent and offers the logo upload. Sector strategy selectors on this page
 * are enabled for the same viewer; the server re-checks both.
 */
export function ParentDirectionNote({
  corpId,
  corporation,
  parent,
  onRefresh,
}: ParentDirectionNoteProps) {
  const [uploading, setUploading] = useState(false);
  const [showRename, setShowRename] = useState(false);
  const [message, setMessage] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const parentHref = `/corporation/${parent.sequentialId ?? parent._id}`;

  async function onUpload(e: React.ChangeEvent<HTMLInputElement>, kind: "logo" | "header") {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    setMessage(null);
    try {
      const formData = new FormData();
      formData.append("file", file);
      formData.append("corporationId", kind === "header" ? corporation._id : corpId);
      const res = await fetch(`/api/upload/corporation-${kind}`, {
        method: "POST",
        body: formData,
      });
      const data = await res.json();
      if (res.ok) {
        setMessage({ type: "success", text: kind === "logo" ? "Logo updated" : "Banner updated" });
        onRefresh();
      } else {
        setMessage({ type: "error", text: apiErrorText(data, "Upload failed") });
      }
    } catch {
      setMessage({ type: "error", text: "Upload failed" });
    } finally {
      setUploading(false);
      e.target.value = "";
    }
  }

  async function removeBanner() {
    setUploading(true);
    setMessage(null);
    try {
      const response = await fetch(`/api/corporations/${corpId}/settings`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ headerImageUrl: null }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(apiErrorText(data, "Could not remove banner"));
      setMessage({ type: "success", text: "Banner removed" });
      onRefresh();
    } catch (error) {
      setMessage({
        type: "error",
        text: error instanceof Error ? error.message : "Could not remove banner",
      });
    } finally {
      setUploading(false);
    }
  }

  return (
    <section
      aria-label="Parent management"
      className="flex flex-wrap items-center justify-between gap-3 rounded border border-card-border bg-card px-4 py-3 text-body"
    >
      <p className="text-muted">
        Managed by{" "}
        <Link href={parentHref} className="font-medium text-foreground hover:underline">
          {parent.name}
        </Link>
        . As its parent&apos;s CEO you can retool this company&apos;s sectors, adjust sector
        pricing, and change its branding. The AI manager will not undo a strategy you choose for{" "}
        {PARENT_DIRECTED_STRATEGY_PROTECTION_TURNS} turns or pricing for{" "}
        {PARENT_DIRECTED_PRICING_PROTECTION_TURNS} turns.
      </p>
      <div className="flex items-center gap-3">
        {message && (
          <span
            role="status"
            className={
              message.type === "error" ? "text-body-sm text-error" : "text-body-sm text-muted"
            }
          >
            {message.text}
          </span>
        )}
        <Link
          href={`${parentHref}/group#directions`}
          className="rounded border border-card-border px-3 py-1.5 text-body-sm font-medium text-foreground hover:bg-background"
        >
          Group console
        </Link>
        <label className="cursor-pointer rounded border border-card-border px-3 py-1.5 text-body-sm font-medium text-foreground hover:bg-background">
          {uploading ? "Uploading..." : "Change logo"}
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif"
            className="sr-only"
            disabled={uploading}
            onChange={(event) => void onUpload(event, "logo")}
          />
        </label>
        <label className="cursor-pointer rounded border border-card-border px-3 py-1.5 text-body-sm font-medium text-foreground hover:bg-background">
          {uploading ? "Uploading..." : "Change banner"}
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif"
            className="sr-only"
            disabled={uploading}
            onChange={(event) => void onUpload(event, "header")}
          />
        </label>
        {corporation.headerImageUrl && (
          <button
            type="button"
            disabled={uploading}
            onClick={() => void removeBanner()}
            className="rounded border border-card-border px-3 py-1.5 text-body-sm"
          >
            Remove banner
          </button>
        )}
        <button
          type="button"
          className="rounded border border-card-border px-3 py-1.5 text-body-sm"
          onClick={() => setShowRename(!showRename)}
        >
          Rename
        </button>
      </div>
      {showRename && (
        <div className="w-full">
          <RenameCorporationSection
            corporation={corporation}
            corpId={corpId}
            onRefresh={onRefresh}
          />
        </div>
      )}
    </section>
  );
}
