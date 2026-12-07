"use client";

import { useCallback, useEffect, useState } from "react";
import { useToast } from "@/contexts/ToastContext";
import { apiErrorText } from "@/lib/errors/catalog";
import { LocalTime } from "@/components/time/LocalTime";
import { OPINION_BODY_MAX, OPINION_BODY_MIN, OPINION_TITLE_MAX } from "@/lib/news/opinion/rules";

interface OpinionPost {
  id: string;
  title: string;
  content: string;
  authorName: string;
  createdAt: string;
  reportCount: number;
}

export default function OpinionDeskPage() {
  const { showToast } = useToast();
  const [posts, setPosts] = useState<OpinionPost[]>([]);
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [inCharacter, setInCharacter] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const response = await fetch("/api/news/opinion", { cache: "no-store" });
    if (response.ok) setPosts(((await response.json()) as { posts: OpinionPost[] }).posts);
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial approved list load
    void load();
  }, [load]);

  async function submit() {
    setBusy(true);
    try {
      const response = await fetch("/api/news/opinion", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title, content, inCharacter }),
      });
      const json = await response.json();
      if (!response.ok) {
        showToast(apiErrorText(json, "Could not submit the op-ed"), "error");
        return;
      }
      setTitle("");
      setContent("");
      setInCharacter(false);
      showToast("Op-ed submitted for editorial review", "success");
    } catch {
      showToast("Network error - please try again", "error");
    } finally {
      setBusy(false);
    }
  }

  async function report(id: string) {
    const response = await fetch(`/api/news/opinion/${id}/report`, { method: "POST" });
    if (response.ok) showToast("Report received", "success");
    else showToast("Could not send the report", "error");
  }

  return (
    <main className="mx-auto w-full max-w-3xl space-y-6 px-4 py-8">
      <header>
        <h1 className="text-display-sm font-semibold text-foreground">Opinion desk</h1>
        <p className="mt-1 text-body-sm text-muted">
          In-character op-eds only. Every submission goes to editorial review before it is
          published, and any reader can report a piece.
        </p>
      </header>

      <section className="rounded-xl border border-card-border bg-card p-4">
        <h2 className="text-body-lg font-semibold text-foreground">Submit an op-ed</h2>
        <label className="mt-3 block text-body-sm text-muted">
          Title
          <input
            value={title}
            maxLength={OPINION_TITLE_MAX}
            onChange={(event) => setTitle(event.target.value)}
            className="mt-1 w-full rounded border border-card-border bg-background px-2 py-1.5 text-foreground"
          />
        </label>
        <label className="mt-3 block text-body-sm text-muted">
          Body
          <textarea
            value={content}
            maxLength={OPINION_BODY_MAX}
            onChange={(event) => setContent(event.target.value)}
            rows={8}
            className="mt-1 w-full rounded border border-card-border bg-background px-2 py-1.5 text-foreground"
          />
        </label>
        <p className="mt-1 text-body-sm text-muted">
          {content.trim().length} of {OPINION_BODY_MIN}-{OPINION_BODY_MAX} characters.
        </p>
        <label className="mt-3 flex items-center gap-2 text-body-sm text-foreground">
          <input
            type="checkbox"
            checked={inCharacter}
            onChange={(event) => setInCharacter(event.target.checked)}
          />
          This piece is written in character.
        </label>
        <button
          type="button"
          disabled={busy || !inCharacter}
          onClick={() => void submit()}
          className="mt-3 rounded-md bg-primary px-3 py-1.5 text-body-sm text-primary-foreground disabled:opacity-50"
        >
          Submit for review
        </button>
      </section>

      <section className="space-y-3">
        <h2 className="text-body-lg font-semibold text-foreground">Published opinion</h2>
        {posts.length === 0 && <p className="text-body-sm text-muted">No approved op-eds yet.</p>}
        {posts.map((post) => (
          <article key={post.id} className="rounded-xl border border-card-border bg-card p-4">
            <h3 className="text-body-lg font-semibold text-foreground">{post.title}</h3>
            <p className="text-body-sm text-muted">
              By {post.authorName} ·{" "}
              <LocalTime value={post.createdAt} options={{ dateStyle: "medium" }} />
            </p>
            <p className="mt-2 whitespace-pre-wrap text-body-sm text-foreground">{post.content}</p>
            <button
              type="button"
              onClick={() => void report(post.id)}
              className="mt-2 text-body-sm text-muted underline"
            >
              Report
            </button>
          </article>
        ))}
      </section>
    </main>
  );
}
