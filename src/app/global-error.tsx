"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useReportedError } from "@/lib/errors/useReportedError";
import { errorCopyFor, formatErrorRef } from "@/lib/errors/presentation";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const reported = useReportedError(error, {
    logPrefix: "Global error",
    codeOverride: "CRITICAL_ERROR",
  });
  const copy = errorCopyFor(reported.code);
  const [copyStatus, setCopyStatus] = useState<"copied" | { manualReference: string } | null>(null);
  const referenceRef = useRef<HTMLParagraphElement>(null);
  const refText = formatErrorRef({
    code: reported.code,
    route: reported.route,
    eventId: reported.eventId,
    digest: reported.digest,
    build: reported.build,
    time: reported.time,
  });

  async function copyReference() {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(refText);
        setCopyStatus("copied");
        return;
      }
    } catch {
      // Clipboard access can be denied even when the API is present.
    }

    setCopyStatus({ manualReference: refText });
  }

  useEffect(() => {
    if (!copyStatus || copyStatus === "copied") return;
    const reference = referenceRef.current;
    const selection = reference?.ownerDocument.getSelection();
    if (reference && selection) {
      const range = reference.ownerDocument.createRange();
      range.selectNodeContents(reference);
      selection.removeAllRanges();
      selection.addRange(range);
    }
  }, [copyStatus]);

  const manualReference = copyStatus && copyStatus !== "copied" ? copyStatus.manualReference : null;

  return (
    <html lang="en">
      <body>
        <div className="min-h-screen bg-background flex items-center justify-center px-6 py-12">
          <div className="w-full max-w-lg space-y-4 rounded-xl border border-card-border bg-card p-6">
            <h1 className="text-heading font-semibold text-foreground">{copy.title}</h1>
            <p className="text-body text-foreground/90">{copy.explanation}</p>
            <ul className="list-disc space-y-0.5 pl-5 text-body text-muted">
              {copy.steps.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ul>
            <p className="text-body text-muted">
              To report it, copy the details below and send them to staff in Discord.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={reset}
                className="rounded-lg bg-primary px-4 py-2 text-body font-medium text-primary-foreground hover:bg-primary/90 transition-colors"
              >
                Try again
              </button>
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="rounded-lg border border-card-border px-4 py-2 text-body font-medium text-foreground hover:bg-card-muted transition-colors"
              >
                Reload page
              </button>
              <button
                type="button"
                onClick={() => void copyReference()}
                className="rounded-lg border border-card-border px-4 py-2 text-body font-medium text-foreground hover:bg-card-muted transition-colors"
              >
                Copy details
              </button>
              <Link href="/" className="px-2 py-2 text-body text-muted hover:text-foreground">
                Home
              </Link>
            </div>
            <div className="border-t border-card-border pt-3 text-body-sm text-muted">
              <span className="font-mono" data-testid="error-code">
                {reported.code}
              </span>
              <p ref={referenceRef} className="mt-0.5 select-text break-all font-mono">
                {manualReference ?? reported.eventId ?? reported.digest ?? "No reference yet"}
              </p>
              <p role="status">
                {copyStatus === "copied" && "Details copied."}
                {manualReference && "Copy the reference above manually."}
              </p>
            </div>
          </div>
        </div>
      </body>
    </html>
  );
}
