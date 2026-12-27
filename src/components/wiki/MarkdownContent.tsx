"use client";

import { WikiMarkdownView, type TocHeading } from "@/components/wiki/WikiMarkdownView";

export type { TocHeading };

export function MarkdownContent(props: { content: string; headings?: TocHeading[] }) {
  return <WikiMarkdownView {...props} />;
}
