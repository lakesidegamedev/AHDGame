"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { AndySprite, type AndyMood } from "@/components/askDrawer/AndySprite";
import type { KeirAdvice } from "@/lib/sidebarWidgets/keirPetShared";

const PAT_REACTIONS: AndyMood[] = ["happy", "laughing", "blush", "wink", "thumbs_up"];
const MAX_ADVICE_QUESTION = 480;

/** The tip on Andy's desk, or null while it loads or when the player has none. */
export function useAndyAdvice(): KeirAdvice | null {
  const [advice, setAdvice] = useState<KeirAdvice | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/sidebar-widgets/keir-pet", {
      credentials: "same-origin",
      signal: controller.signal,
    })
      .then((response) => (response.ok ? response.json() : null))
      .then((body: { advice?: KeirAdvice | null } | null) => setAdvice(body?.advice ?? null))
      // Without a tip the desk offers to explain the page, which is all it needs.
      .catch(() => setAdvice(null));
    return () => controller.abort();
  }, []);
  return advice;
}

/** The question the desk's button asks. It repeats the tip, which Andy's answer needs. */
export function adviceQuestion(advice: Pick<KeirAdvice, "title" | "why">): string {
  const title = advice.title.trim();
  const ended = title.endsWith(".") || title.endsWith("!") || title.endsWith("?");
  return `${title}${ended ? "" : "."} ${advice.why} Why, and what should I do about it?`.slice(
    0,
    MAX_ADVICE_QUESTION
  );
}

/** The empty drawer: Andy at his desk with today's tip, and a few questions to start from. */
export function AndyHome({
  mood,
  advice,
  starters,
  disabled,
  wide = false,
  onAsk,
}: {
  mood: AndyMood;
  advice: KeirAdvice | null;
  starters: string[];
  disabled: boolean;
  /** The full page, which has room for a larger Andy. */
  wide?: boolean;
  onAsk: (question: string) => void;
}) {
  const [pat, setPat] = useState<{ mood: AndyMood; key: number } | null>(null);
  useEffect(() => {
    if (!pat) return;
    const t = window.setTimeout(() => setPat(null), 1200);
    return () => window.clearTimeout(t);
  }, [pat]);

  const title = advice?.title ?? "Ask about this page";
  const body = advice?.why ?? "Answers come from the game's live rules and data, with sources.";
  return (
    <div className={wide ? "" : "flex flex-1 flex-col justify-end"}>
      <div className={wide ? "flex justify-center" : "pl-2"}>
        <button
          type="button"
          onClick={() =>
            setPat({
              mood: PAT_REACTIONS[Math.floor(Math.random() * PAT_REACTIONS.length)]!,
              key: Date.now(),
            })
          }
          aria-label="Pat Andy"
          className="block rounded-lg leading-[0] focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          <AndySprite key={pat?.key ?? "rest"} mood={pat?.mood ?? mood} scale={wide ? 4 : 3} />
        </button>
      </div>
      <section
        aria-label={advice ? "Andy's tip" : "Ask Andy"}
        data-andy-desk
        className="rounded-2xl border-t-2 border-card-border bg-card-elevated p-4"
      >
        <h2 className="text-heading font-semibold leading-snug tracking-tight text-foreground">
          {title}
        </h2>
        <p className="mt-1.5 text-body leading-relaxed text-muted">{body}</p>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={disabled}
            onClick={() => onAsk(advice ? adviceQuestion(advice) : "Explain what I'm looking at")}
            className="min-h-[44px] flex-1 rounded-xl bg-primary px-4 text-body font-semibold text-primary-foreground transition-opacity hover:opacity-90 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-card disabled:opacity-50"
          >
            {advice ? "Show me why" : "Explain this page"}
          </button>
          {advice?.link && (
            <Link
              href={advice.link}
              className="inline-flex min-h-[44px] items-center rounded-xl px-3 text-body font-medium text-muted hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              Open page
            </Link>
          )}
        </div>
      </section>
      <ul className="mt-3 divide-y divide-card-border/70">
        {starters.slice(0, 3).map((s) => (
          <li key={s}>
            <button
              type="button"
              onClick={() => onAsk(s)}
              disabled={disabled}
              className="flex min-h-[48px] w-full items-center gap-3 rounded-md px-1 py-2 text-left text-body text-foreground transition-colors hover:text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50"
            >
              <span className="flex-1">{s}</span>
              <ChevronRight className="h-4 w-4 shrink-0 text-muted" aria-hidden />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
