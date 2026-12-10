"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import type { ChangelogPost } from "@/lib/changelog/types";
import { formatDate } from "../changelogUtils";
import { estimateReadingMinutes } from "@/lib/changelog/postUtils";
import { ChangelogMarkdown } from "./ChangelogMarkdown";
import { AREA_STYLES, BADGE_STYLES, TAG_CHIP_CLASSES } from "./postStyles";

interface ChangelogPostCardProps {
  post: ChangelogPost;
  patches: ChangelogPost[];
  latestSlug?: string;
  showAreas?: boolean;
  /** Dev-view posts have no public page, so the card stays inert there. */
  linkToPost?: boolean;
}

/**
 * One release in the feed: headline, date, summary, labels, and a link out.
 * The card only helps decide whether to open the full release at
 * /changelog/[slug].
 */
export function ChangelogPostCard({
  post,
  patches,
  latestSlug,
  showAreas = false,
  linkToPost = true,
}: ChangelogPostCardProps) {
  const [expanded, setExpanded] = useState(false);
  const minutes = estimateReadingMinutes(post.body);
  const isLatest = post.slug === latestSlug;
  const hasLatest = isLatest || patches.some((patch) => patch.slug === latestSlug);

  const header = (
    <>
      <div className="mb-1 flex flex-wrap items-center gap-2">
        <span
          className={`font-mono text-body font-bold ${isLatest ? "text-primary" : "text-foreground"}`}
        >
          v{post.version}
        </span>
        <span className="text-body-sm text-muted">{formatDate(post.date)}</span>
        <span className="text-body-sm text-muted">·</span>
        <span className="text-body-sm text-muted">{minutes} min read</span>
        {post.era && (
          <span className="rounded-full border border-card-border bg-background px-2 py-0.5 text-body-sm font-medium uppercase tracking-wide text-muted">
            {post.era}
          </span>
        )}
        {isLatest && (
          <span className="rounded-full bg-primary/15 px-2 py-0.5 text-body-sm font-medium text-primary">
            Latest
          </span>
        )}
      </div>
      <h2 className="text-body-lg font-semibold text-foreground">{post.title}</h2>
      <p className="mt-1 text-body leading-relaxed text-muted">{post.summary}</p>
    </>
  );

  return (
    <article className="relative pl-8">
      <div
        className={`absolute left-0 top-1.5 h-[15px] w-[15px] rounded-full border-2 ${
          hasLatest ? "border-primary bg-primary/20" : "border-card-border bg-card"
        }`}
      />

      {linkToPost ? (
        <Link href={`/changelog/${post.slug}`} className="group block">
          {header}
          <span className="mt-2 inline-flex items-center gap-1 text-body-sm font-medium text-primary group-hover:underline">
            Read the full post
            <ArrowRight className="h-3 w-3 transition-transform group-hover:translate-x-0.5" />
          </span>
        </Link>
      ) : (
        <div>
          {header}
          {/* Dev posts have no public page to link to, so they keep the
              expand-in-place body they have always had. */}
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            aria-expanded={expanded}
            className="mt-2 text-body-sm font-medium text-primary hover:underline"
          >
            {expanded ? "Hide notes" : "Show notes"}
          </button>
          {expanded && (
            <div className="mt-3 border-t border-card-border pt-3">
              <ChangelogMarkdown content={post.body} compact />
            </div>
          )}
        </div>
      )}

      <div className="mt-2 flex flex-wrap gap-1.5">
        {post.badges.map((badge) => {
          const style = BADGE_STYLES[badge];
          return (
            <span
              key={badge}
              className={`rounded-full border px-2 py-0.5 text-body-sm font-medium ${style.classes}`}
            >
              {style.label}
            </span>
          );
        })}
        {post.tags.map((tag) => (
          <span key={tag} className={TAG_CHIP_CLASSES}>
            {tag}
          </span>
        ))}
        {showAreas &&
          post.areas?.map((area) => {
            const style = AREA_STYLES[area];
            return (
              <span
                key={area}
                className={`rounded-full border px-2 py-0.5 text-body-sm font-medium ${style.classes}`}
              >
                {style.label}
              </span>
            );
          })}
      </div>
      {patches.length > 0 && (
        <div className="mt-4 border-l border-card-border pl-4">
          <h3 className="text-body-lg font-semibold text-muted">Patch releases</h3>
          <ul className="mt-2 space-y-3">
            {patches.map((patch) => {
              const titlePrefix = `${patch.version}: `;
              const title = patch.title.startsWith(titlePrefix)
                ? patch.title.slice(titlePrefix.length)
                : patch.title;
              return (
                <li key={patch.slug}>
                  <Link
                    href={`/changelog/${patch.slug}`}
                    className="text-body font-medium text-primary hover:underline"
                  >
                    <span className="mr-2 font-mono">v{patch.version}</span>
                    {title}
                  </Link>
                  <div className="flex flex-wrap items-center gap-2 text-body-sm text-muted">
                    <span>{formatDate(patch.date)}</span>
                    {patch.slug === latestSlug && (
                      <span className="rounded-full bg-primary/15 px-2 py-0.5 font-medium text-primary">
                        Latest
                      </span>
                    )}
                  </div>
                  {patch.summary && (
                    <p className="mt-1 text-body-sm leading-relaxed text-muted">{patch.summary}</p>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </article>
  );
}
