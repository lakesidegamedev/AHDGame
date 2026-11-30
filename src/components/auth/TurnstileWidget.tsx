"use client";

/**
 * Cloudflare Turnstile challenge widget. Renders nothing when
 * NEXT_PUBLIC_TURNSTILE_SITE_KEY isn't set (local dev / any deploy without
 * Turnstile configured) — matches the fail-open posture of
 * `verifyTurnstileToken` on the server side, so the form still works without
 * the env var, just without the challenge.
 */
import { useEffect, useId, useRef, useState } from "react";

const SCRIPT_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
const SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;

interface TurnstileRenderOptions {
  sitekey: string;
  callback: (token: string) => void;
  "expired-callback"?: () => void;
  "error-callback"?: (code?: string) => void;
  theme?: "light" | "dark" | "auto";
}

interface TurnstileGlobal {
  render: (container: HTMLElement, options: TurnstileRenderOptions) => string;
  remove: (widgetId: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileGlobal;
  }
}

let scriptLoadPromise: Promise<void> | null = null;
function loadTurnstileScript(): Promise<void> {
  if (window.turnstile?.render) return Promise.resolve();
  if (!scriptLoadPromise) {
    scriptLoadPromise = new Promise<void>((resolve, reject) => {
      const script = document.createElement("script");
      script.src = SCRIPT_SRC;
      script.async = true;
      script.defer = true;
      const fail = () => {
        window.clearTimeout(timer);
        script.onload = script.onerror = null;
        script.remove();
        reject(new Error("Failed to load verification"));
      };
      const timer = window.setTimeout(fail, 20000);
      script.onload = () => {
        if (!window.turnstile?.render) return fail();
        window.clearTimeout(timer);
        resolve();
      };
      script.onerror = fail;
      document.head.appendChild(script);
    }).catch((error: unknown) => {
      scriptLoadPromise = null;
      throw error;
    });
  }
  return scriptLoadPromise;
}

interface TurnstileWidgetProps {
  onVerify: (token: string) => void;
  onExpire?: () => void;
}

export function TurnstileWidget({ onVerify, onExpire }: TurnstileWidgetProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const widgetIdRef = useRef<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const reactId = useId();
  const [attempt, setAttempt] = useState(0);
  const callbacks = useRef({ onVerify, onExpire });
  useEffect(() => {
    callbacks.current = { onVerify, onExpire };
  }, [onVerify, onExpire]);

  useEffect(() => {
    if (!SITE_KEY || !containerRef.current) return;
    let cancelled = false;

    loadTurnstileScript()
      .then(() => {
        if (cancelled || !containerRef.current || !window.turnstile) return;
        widgetIdRef.current = window.turnstile.render(containerRef.current, {
          sitekey: SITE_KEY,
          callback: (token) => {
            if (cancelled) return;
            setFailure(null);
            callbacks.current.onVerify(token);
          },
          "expired-callback": () => {
            if (!cancelled) callbacks.current.onExpire?.();
          },
          "error-callback": (code) => {
            if (cancelled) return;
            callbacks.current.onExpire?.();
            setFailure(
              code && /^\d{6}$/.test(code)
                ? `Verification couldn’t finish (Cloudflare code ${code}).`
                : "Verification couldn’t finish."
            );
          },
          theme: "auto",
        });
      })
      .catch(() => {
        if (!cancelled) setFailure("The verification widget couldn’t load.");
      });

    return () => {
      cancelled = true;
      if (widgetIdRef.current && window.turnstile) {
        window.turnstile.remove(widgetIdRef.current);
        widgetIdRef.current = null;
      }
    };
  }, [attempt]);

  if (!SITE_KEY) return null;

  return (
    <div className="flex flex-col items-center gap-1">
      <div ref={containerRef} id={`turnstile-${reactId}`} />
      {failure && (
        <div className="text-body-sm">
          <p role="status">{failure} You can retry without losing your entries.</p>
          <button
            type="button"
            className="text-primary underline"
            onClick={() => {
              onExpire?.();
              setFailure(null);
              setAttempt((n) => n + 1);
            }}
          >
            Retry verification
          </button>
        </div>
      )}
    </div>
  );
}
