"use client";

import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { usePathname } from "next/navigation";
import { gameHref } from "@/lib/navigation/sharedGameLink";
import { useTranslations } from "next-intl";

const Modal = dynamic(() => import("@/components/ui/Modal").then((m) => m.Modal));

const key = "ahd.sharedGamePage";
const lifetime = 5 * 60 * 1000;

export function sharedPath(value: unknown) {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//")) return;
  return gameHref("https://ahousedividedgame.com" + value);
}

function forget() {
  try {
    sessionStorage.removeItem(key);
  } catch {
    /* Storage may be disabled. */
  }
}

export function takeSharedPage(now: number) {
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) ?? "null");
    if (typeof saved?.at === "number" && saved.at <= now && now - saved.at < lifetime)
      return sharedPath(saved.path);
  } catch {
    return;
  } finally {
    forget();
  }
}

// The app puts a game path in the fragment. It never becomes an OAuth redirect.
export function SharedGameLink({ hasSession }: { hasSession: boolean }) {
  const t = useTranslations("nav.mobileLinks");
  const pathname = usePathname();
  const [offer, setOffer] = useState<{ path: string; login: boolean } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    function check() {
      if (pathname === "/login" && location.hash.startsWith("#shared=")) {
        forget();
        const path = sharedPath(new URLSearchParams(location.hash.slice(1)).get("shared"));
        history.replaceState(history.state, "", location.pathname + location.search);
        if (path) setOffer({ path, login: true });
        return;
      }
      if (pathname === "/profile" && hasSession) {
        const path = takeSharedPage(Date.now());
        if (path) setOffer({ path, login: false });
      } else if (pathname !== "/create-character" && pathname !== "/login") {
        forget();
        setOffer(null);
      }
    }
    check();
    window.addEventListener("hashchange", check);
    return () => window.removeEventListener("hashchange", check);
  }, [pathname, hasSession]);
  if (!offer) return null;
  function dismiss() {
    forget();
    setOffer(null);
    setFailed(false);
  }
  function signIn(path: string) {
    try {
      sessionStorage.setItem(key, JSON.stringify({ at: Date.now(), path }));
      setOffer(null);
    } catch {
      setFailed(true);
    }
  }
  return (
    <Modal open onClose={dismiss} title={t("title")}>
      <p className="text-body text-muted">{offer.login ? t("intro") : t("continue")}</p>
      <p className="my-4 break-all rounded-lg bg-card-elevated p-3 text-body">
        {offer.path.split("?")[0].split("#")[0]}
      </p>
      {failed && <p role="alert">{t("storage")}</p>}
      <div className="flex flex-col gap-2">
        {offer.login && !failed && (
          <button
            className="min-h-12 rounded-lg bg-primary font-semibold text-primary-foreground"
            type="button"
            onClick={() => signIn(offer.path)}
          >
            {t("signIn")}
          </button>
        )}
        <button
          type="button"
          className="min-h-12 rounded-lg border border-card-border font-semibold"
          onClick={() => {
            dismiss();
            location.replace(offer.path);
          }}
        >
          {offer.login ? t("guest") : t("open")}
        </button>
        <button type="button" className="min-h-12" onClick={dismiss}>
          {t("cancel")}
        </button>
      </div>
    </Modal>
  );
}
