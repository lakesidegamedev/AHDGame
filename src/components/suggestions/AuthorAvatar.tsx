"use client";

import { Avatar } from "@/components/Avatar";

const SIZES = {
  sm: "h-8 w-8",
  md: "h-10 w-10",
  lg: "h-16 w-16",
} as const;

/** Suggestion-forum portrait: the shared square avatar (image or initial). */
export function AuthorAvatar({
  name,
  url,
  size = "md",
  borderKey,
  tintColor,
}: {
  name: string | null | undefined;
  url: string | null | undefined;
  size?: keyof typeof SIZES;
  borderKey?: string | null;
  tintColor?: string | null;
}) {
  return (
    <Avatar
      name={name?.trim() || "?"}
      url={url}
      size={SIZES[size]}
      borderKey={borderKey}
      tintColor={tintColor}
    />
  );
}
