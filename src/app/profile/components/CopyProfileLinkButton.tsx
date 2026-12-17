"use client";

import { ShareGamePage } from "@/components/ShareGamePage";

export function CopyProfileLinkButton({ href }: { href: string }) {
  return <ShareGamePage href={href} />;
}
