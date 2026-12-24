"use client";

import Image from "next/image";
import { STATE_FLAGS } from "@/lib/constants/flags";
import { bypassNextImageOptimization } from "@/lib/images/bypassImageOptimization";

interface StateFlagProps {
  stateId: string;
  size?: "sm" | "md" | "lg";
  width?: number;
  height?: number;
  className?: string;
  title?: string;
}

const sizeMap = {
  sm: { width: 16, height: 11 },
  md: { width: 20, height: 14 },
  lg: { width: 24, height: 16 },
};

/**
 * Inline state/regional flag proxied through `/api/flags/[stateId]`.
 * Renders nothing when no flag asset is registered for the region id.
 */
export function StateFlag({
  stateId,
  size = "sm",
  width,
  height,
  className = "",
  title,
}: StateFlagProps) {
  const upper = stateId.toUpperCase();
  if (!STATE_FLAGS[upper]) return null;
  const dims = sizeMap[size];
  const finalWidth = width ?? dims.width;
  const finalHeight = height ?? dims.height;
  const flagUrl = `/api/flags/${upper}`;

  return (
    <Image
      src={flagUrl}
      alt={`${upper} flag`}
      width={finalWidth}
      height={finalHeight}
      className={`inline-block shrink-0 rounded-sm object-cover ${className}`}
      title={title || upper}
      priority={false}
      unoptimized={bypassNextImageOptimization(flagUrl)}
    />
  );
}
