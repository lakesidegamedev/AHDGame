"use client";

import { useState } from "react";
import Image from "next/image";
import type { ProfileBorderKey } from "@/lib/db/types/patreon";
import { ProfileBorder } from "@/components/patreon/ProfileBorder";
import { bypassNextImageOptimization } from "@/lib/images/bypassImageOptimization";

interface AvatarProps {
  url?: string | null;
  name: string;
  /** Tailwind size class, default "h-8 w-8" */
  size?: string;
  className?: string;
  /** Overrides the fallback initial's text class. */
  initialClassName?: string;
  /** Patreon profile border — shows a miniaturized version of the profile-view frame.
   *  Accepts string because border keys arrive as plain strings via JSON serialization. */
  borderKey?: ProfileBorderKey | string | null;
  /** Patreon highlight colour for tintable borders */
  tintColor?: string | null;
}

/**
 * Reusable avatar: shows uploaded image or falls back to initial letter.
 * Always renders as a rounded rectangle. When a borderKey is provided the
 * avatar is wrapped in a scaled-down ProfileBorder frame.
 */
export function Avatar({
  url,
  name,
  size = "h-8 w-8",
  className = "",
  initialClassName = "text-body-sm",
  borderKey,
  tintColor,
}: AvatarProps) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const initial = (name || "?").charAt(0).toUpperCase();
  const hasBorder = !!borderKey;
  const shape = "rounded-lg";

  const core = (
    <div
      className={`relative flex items-center justify-center overflow-hidden ${shape} bg-muted/20 font-bold shrink-0 ${initialClassName} ${size} ${hasBorder ? "" : className}`}
    >
      {url && failedUrl !== url ? (
        <Image
          src={url}
          alt={name}
          fill
          className="object-cover"
          sizes="64px"
          unoptimized={bypassNextImageOptimization(url)}
          onError={() => setFailedUrl(url)}
        />
      ) : (
        initial
      )}
    </div>
  );

  if (hasBorder) {
    return (
      <ProfileBorder
        borderKey={borderKey as ProfileBorderKey}
        tintColor={tintColor}
        size="sm"
        className={`shrink-0 self-start ${className}`}
      >
        {core}
      </ProfileBorder>
    );
  }

  return core;
}
