import type { ReactNode } from "react";
import Link from "next/link";

import { gameHref } from "@/lib/navigation/sharedGameLink";

// Only link game pages in player mail. Keep other text and punctuation intact.
export function MessageLinks({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  let start = 0;
  let plain = 0;
  while (start < text.length) {
    if (!text[start].trim() || "([<".includes(text[start])) {
      start++;
      continue;
    }
    let end = start + 1;
    while (end < text.length && text[end].trim()) end++;
    let last = end;
    while (last > start && ".,!?;:)]>".includes(text[last - 1])) last--;
    const word = text.slice(start, last);
    const href = gameHref(word);
    if (href) {
      parts.push(
        text.slice(plain, start),
        <Link
          key={start}
          href={href}
          prefetch={false}
          className="font-medium text-primary underline underline-offset-2"
        >
          {word}
        </Link>
      );
      plain = last;
    }
    start = end;
  }
  return (
    <>
      {parts}
      {text.slice(plain)}
    </>
  );
}
