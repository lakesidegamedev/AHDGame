"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Share2 } from "lucide-react";
import { Modal } from "@/components/ui/Modal";

// Build from the public object's route. Never copy the current page URL,
// which may include the viewer's filters, return notification or fragment.
export function shareAddress(origin: string, href: string) {
  const page = href.split("#")[0].split("?")[0];
  const base = page.slice(0, page.lastIndexOf("/"));
  const id = page.slice(base.length + 1);
  if (
    !["/character", "/congress/bills", "/corporation", "/elections", "/politicians/npp"].includes(
      base
    )
  )
    return;
  if (!id || id === "." || id === ".." || id.includes("%") || id.includes("\\")) return;
  const url = new URL(base + "/" + encodeURIComponent(id), origin);
  if (url.hostname === "www.ahousedividedgame.com") url.hostname = "ahousedividedgame.com";
  if (base === "/elections") {
    const cycle = new URL(href, origin).searchParams.get("cycle");
    if (cycle && [...cycle].every((c) => c >= "0" && c <= "9"))
      url.searchParams.set("cycle", cycle);
  }
  return url.href;
}

export function ShareGamePage({ href }: { href: string }) {
  const t = useTranslations("nav.gameShare");
  const [url, setUrl] = useState<string>();
  const [status, setStatus] = useState<"copied" | "manual" | "unavailable">();
  const close = () => {
    setUrl(undefined);
    setStatus(undefined);
  };
  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setStatus("copied");
    } catch {
      setStatus("manual");
    }
  }
  async function share(value: string) {
    try {
      await navigator.share({ url: value });
      close();
    } catch (error) {
      if (!(error instanceof Error && error.name === "AbortError")) setStatus("manual");
    }
  }
  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        className="inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-md border border-card-border bg-card px-2.5 text-body-sm font-medium text-foreground hover:bg-card-elevated"
        onClick={() => {
          const value = shareAddress(window.location.origin, href);
          setUrl(value);
          setStatus(value ? undefined : "unavailable");
        }}
      >
        <Share2 className="size-4" aria-hidden />
        {t("share")}
      </button>
      {(url || status === "unavailable") && (
        <Modal open onClose={close} title={t("title")}>
          {url && (
            <>
              <input
                readOnly
                value={url}
                aria-label={t("address")}
                onFocus={(event) => event.currentTarget.select()}
                onClick={(event) => event.currentTarget.select()}
                className="min-h-12 w-full rounded-lg border border-card-border bg-background px-3 text-body text-foreground"
              />
              <div className="mt-4 flex flex-wrap gap-3">
                <button
                  type="button"
                  className="min-h-12 grow rounded-lg bg-primary px-4 font-semibold text-primary-foreground"
                  onClick={() => void copy(url)}
                >
                  {t("copy")}
                </button>
                {typeof navigator.share === "function" && (
                  <button
                    type="button"
                    className="min-h-12 grow rounded-lg border border-card-border px-4 font-semibold text-foreground"
                    onClick={() => void share(url)}
                  >
                    {t("system")}
                  </button>
                )}
              </div>
            </>
          )}
          <p role="status" className="mt-3 text-body-sm text-muted">
            {status && t(status)}
          </p>
        </Modal>
      )}
    </>
  );
}
