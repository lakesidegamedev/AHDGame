"use client";

import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";

type Notice = {
  href?: string;
  text: "blocked" | "email" | "opening" | "copied" | "manual";
  host?: string;
};

export function mobileLink(event: MouseEvent): HTMLAnchorElement | null {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  )
    return null;
  const anchor = event.composedPath().find((node) => node instanceof HTMLAnchorElement);
  if (
    !(anchor instanceof HTMLAnchorElement) ||
    anchor.target.toLowerCase() !== "_blank" ||
    !anchor.hasAttribute("href") ||
    anchor.hasAttribute("download")
  )
    return null;
  return anchor;
}

// Phone webviews route same-window navigations through the native link policy.
// Keep the browser's normal anchor activation, including referrer controls.
export function routeMobileLink(event: MouseEvent, notify: (notice: Notice) => void) {
  const anchor = mobileLink(event);
  if (!anchor) return;
  if (
    !["https:", "http:", "mailto:"].includes(anchor.protocol) ||
    anchor.username ||
    anchor.password
  ) {
    event.preventDefault();
    notify({ text: "blocked" });
    return;
  }
  const original = anchor.target;
  anchor.target = "_self";
  window.setTimeout(() => {
    if (anchor.target === "_self") anchor.target = original;
  }, 0);
  if (anchor.origin !== window.location.origin) {
    notify({
      text: anchor.protocol === "mailto:" ? "email" : "opening",
      host: anchor.host,
      href: anchor.href,
    });
  }
}

export function MobileLinkHandler() {
  const t = useTranslations("nav.mobileLinks");
  const [notice, setNotice] = useState<Notice | null>(null);

  useEffect(() => {
    const handle = (event: MouseEvent) => routeMobileLink(event, setNotice);
    const clear = () => setNotice(null);
    document.addEventListener("click", handle);
    document.addEventListener("visibilitychange", clear);
    window.addEventListener("pagehide", clear);
    return () => {
      document.removeEventListener("click", handle);
      document.removeEventListener("visibilitychange", clear);
      window.removeEventListener("pagehide", clear);
    };
  }, []);
  useEffect(() => {
    if (!notice || notice.text === "manual") return;
    const timeout = window.setTimeout(() => setNotice(null), 8000);
    return () => window.clearTimeout(timeout);
  }, [notice]);
  if (!notice) return null;
  const { href, text } = notice;
  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setNotice({ text: "copied" });
    } catch {
      setNotice({ text: "manual", href: value });
    }
  }
  return (
    <aside
      aria-label={t("options")}
      className="fixed inset-x-3 top-[max(1rem,env(safe-area-inset-top))] z-[10000] mx-auto max-w-md rounded-xl border border-card-border bg-card px-4 pt-3 text-body text-foreground shadow-lg"
    >
      <p role="status" className="break-all">
        {text === "opening" ? t("opening", { host: notice.host ?? "" }) : t(text)}
      </p>
      {href && notice.text === "manual" && (
        <input
          readOnly
          aria-label="Link"
          className="w-full bg-background"
          onFocus={(e) => e.target.select()}
          value={href}
        />
      )}
      <div className="flex flex-wrap gap-3">
        {href && (
          <>
            <a
              className="inline-flex min-h-12 items-center text-primary"
              rel="noreferrer"
              href={href}
            >
              {t("retry")}
            </a>
            <button type="button" className="min-h-12 text-primary" onClick={() => void copy(href)}>
              {t("copy")}
            </button>
          </>
        )}
        <button type="button" className="ml-auto min-h-12" onClick={() => setNotice(null)}>
          {t("dismiss")}
        </button>
      </div>
    </aside>
  );
}
