"use client";

import { useState } from "react";
import { MAX_UNION_NAME_LENGTH } from "@/lib/unions/unionFounding";
import { apiErrorText } from "@/lib/errors/catalog";

export function UnionBrandingPanel({
  unionId,
  name,
  disabled,
  onUpdated,
}: {
  unionId: string;
  name: string;
  disabled: boolean;
  onUpdated: () => void;
}) {
  const [draft, setDraft] = useState(name);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState("");
  async function submit(method: "PATCH" | "POST") {
    setBusy(true);
    setResult("");
    try {
      const form = new FormData();
      if (file) form.append("file", file);
      const response = await fetch(
        `/api/unions/${unionId}/branding`,
        method === "PATCH"
          ? {
              method,
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ name: draft }),
            }
          : { method, body: form }
      );
      const body = await response.json();
      if (!response.ok) setResult(apiErrorText(body, "Could not update union identity."));
      else {
        setResult(method === "PATCH" ? "Union name updated." : "Union logo updated.");
        onUpdated();
      }
    } catch {
      setResult("Network error updating union identity.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-3 border-t border-card-border pt-3">
      <p className="text-body-sm font-medium text-muted">Union name and logo</p>
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1">
          <span className="text-body-sm">Name</span>
          <input
            className="rounded border border-card-border bg-background px-2 py-1"
            value={draft}
            maxLength={MAX_UNION_NAME_LENGTH}
            onChange={(event) => setDraft(event.target.value)}
            disabled={disabled || busy}
          />
        </label>
        <button
          type="button"
          className="rounded border border-card-border px-3 py-1 disabled:opacity-50"
          disabled={disabled || busy || !draft.trim() || draft.trim() === name}
          onClick={() => void submit("PATCH")}
        >
          Save name
        </button>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1">
          <span className="text-body-sm">Logo (JPEG, PNG, WebP or GIF, up to 2 MB)</span>
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif"
            onChange={(event) => setFile(event.target.files?.[0] ?? null)}
            disabled={disabled || busy}
          />
        </label>
        <button
          type="button"
          className="rounded border border-card-border px-3 py-1 disabled:opacity-50"
          disabled={disabled || busy || !file}
          onClick={() => void submit("POST")}
        >
          Upload logo
        </button>
      </div>
      {result && (
        <p role="status" className="text-body-sm">
          {result}
        </p>
      )}
    </div>
  );
}
