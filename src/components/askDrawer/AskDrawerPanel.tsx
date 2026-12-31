"use client";
import type { Turn } from "@/components/askDrawer/AskTurnView";
import { absoluteAskUrl, Icon, ICONS, TurnView } from "@/components/askDrawer/AskTurnView";
import { AskThreadList } from "@/components/askDrawer/AskThreadList";
import { AndyHome, useAndyAdvice } from "@/components/askDrawer/AndyHome";
import { AndyMenu } from "@/components/askDrawer/AndyMenu";
import { ChevronDown, History } from "lucide-react";

import { useCallback, useEffect, useRef, useState } from "react";

import {
  askEnergy,
  askJson,
  askQuestion,
  chargeLine,
  cleanSuggestions,
  energySpent,
  suggestQuestions,
  type AskAnswerPayload,
  type AskCitation,
  type AskMe,
  type AskUpgradeOffer,
  type AskUsage,
} from "@/components/askDrawer/askDrawerApi";
import { useAskLength } from "@/components/askDrawer/askLength";
import { recoverFinishedAnswer } from "@/components/askDrawer/askRecovery";
import {
  capturePageContext,
  pageLabel,
  type AskPageContext,
} from "@/components/askDrawer/pageContext";
import { AskUsageBars, lowEnergyLine } from "@/components/askDrawer/AskUsageBars";
import { AskUpgradeCard } from "@/components/askDrawer/AskUpgradeCard";
import { ANDY_PAGE_PATH } from "@/lib/askDrawer/askService";

import {
  ANDY_STATES,
  AndyAvatar,
  AndySprite,
  type AndyMood,
} from "@/components/askDrawer/AndySprite";

import {
  ALERT_MS,
  IDLE_SLEEP_MS,
  LONG_WAIT_MS,
  finishMood,
  andyMood as pickAndyMood,
  moodForStatus,
  type AndyRest,
} from "@/components/askDrawer/andyMood";

// Ask Andy: the question as a bubble, one line saying what Andy is doing, the
// answer as plain prose with quiet actions beneath, and one composer box. Used
// by the drawer, the side tray and the full page. Signed in with the player's
// game account and able to read the page they are on.

export type AskDrawerSide = "left" | "right";

const STARTERS = [
  "What should I do next here?",
  "How are these numbers calculated?",
  "What changed recently?",
];
const PAGE_STARTERS = [
  "What should I do this turn?",
  "How is my approval worked out?",
  "How do I make my company more profitable?",
];

const MAX_QUESTION = 500;
const SHARE_KEY = "ahd-ask-drawer-share-page";

function newTurn(question: string): Turn {
  return {
    key: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    question,
    ack: null,
    answer: "",
    status: "Reading the question",
    streaming: true,
    citations: [],
    areas: [],
    followups: [],
    answerId: null,
    usedMcp: false,
    error: null,
    retryable: false,
    upgrade: null,
    feedback: null,
    trail: [],
    elapsedMs: null,
    proposedAction: null,
    offer: null,
    chargeNote: null,
    extras: {},
    ratePrompt: null,
    full: false,
  };
}

function readFlag(key: string, fallback: boolean): boolean {
  try {
    const value = localStorage.getItem(key);
    return value === null ? fallback : value === "true";
  } catch {
    return fallback;
  }
}

function writeFlag(key: string, value: boolean) {
  try {
    localStorage.setItem(key, String(value));
  } catch {
    // Preference only lasts this visit.
  }
}

function clientReqId(): string {
  return Math.random().toString(36).slice(2, 12) + Date.now().toString(36);
}

/** Andy, with a small "!" bubble while the first words of an answer arrive. */
function AndyWithAlert({
  mood,
  alerting,
  scale,
  avatar = false,
  size = 38,
}: {
  mood: AndyMood;
  alerting: boolean;
  scale?: number;
  size?: number;
  /** A round head-and-shoulders crop, for the header. */
  avatar?: boolean;
}) {
  return (
    <span className="relative inline-flex">
      {avatar ? <AndyAvatar mood={mood} size={size} /> : <AndySprite mood={mood} scale={scale} />}
      {alerting && (
        <span
          aria-hidden
          data-andy-alert
          className="absolute -right-2 -top-1 flex h-4 w-4 items-center justify-center rounded-full bg-warning text-body-sm font-bold leading-none text-foreground shadow"
        >
          !
        </span>
      )}
    </span>
  );
}

export type AskMode = "auto" | "harder";

export function AskDrawerPanel({
  side,
  onClose,
  onSwapSide,
  embedded = false,
  layout = "drawer",
  initialConvId = null,
}: {
  side: AskDrawerSide;
  onClose: () => void;
  onSwapSide: () => void;
  /** Inside the side tray, which has its own close button. */
  embedded?: boolean;
  /** "page" fills the full Andy page, with past chats at the side. */
  layout?: "drawer" | "page";
  /** A chat to open straight away. */
  initialConvId?: string | null;
}) {
  const fullPage = layout === "page";
  const [view, setView] = useState<"thread" | "history">("thread");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [convId, setConvId] = useState<string | null>(null);
  const [question, setQuestion] = useState("");
  const [length, setLength] = useAskLength();
  const [sharePage, setSharePage] = useState(true);
  const [page, setPage] = useState<AskPageContext | null>(null);
  const [usage, setUsage] = useState<AskUsage | null>(null);
  const [upgrade, setUpgrade] = useState<AskUpgradeOffer | null>(null);
  const [planLabel, setPlanLabel] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // A one-off reaction (wave on open, nod on the ack, thumbs up when an answer lands).
  const [flash, setFlash] = useState<AndyMood | null>("wave");
  const [typing, setTyping] = useState(false);
  // What Andy does while research runs: the step's state, then a rotation if it goes quiet.
  const [stepMood, setStepMood] = useState<AndyMood>("thinking");
  const [quietPeriods, setQuietPeriods] = useState(0);
  // The "!" when the first words of an answer arrive, before Andy starts talking.
  const [alerting, setAlerting] = useState(false);
  const [rest, setRest] = useState<AndyRest>(null);
  const [answersLanded, setAnswersLanded] = useState(0);
  const advice = useAndyAdvice();
  const [suggested, setSuggested] = useState<string[] | null>(null);
  const alertedRef = useRef<string | null>(null);
  const alertTimerRef = useRef(0);
  const restTimerRef = useRef(0);
  const lastActivityRef = useRef(0);
  const swipeRef = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const reqIdRef = useRef<string | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  /* eslint-disable react-hooks/set-state-in-effect -- reading browser-only preferences and the page */
  useEffect(() => {
    // The full page has nothing behind it to read.
    setSharePage(!fullPage && readFlag(SHARE_KEY, true));
    setPage(capturePageContext());
    inputRef.current?.focus();
    lastActivityRef.current = Date.now();
  }, [fullPage]);
  /* eslint-enable react-hooks/set-state-in-effect */

  const loadMe = useCallback(() => {
    askJson<AskMe>("me")
      .then((me) => {
        setUnavailable(null);
        if (me.usage) setUsage(me.usage);
        setUpgrade(me.upgrade ?? null);
        setPlanLabel(me.entitlement?.label ?? null);
        if (me.entitlement && me.entitlement.allowed === false) {
          setUnavailable("Ask could not confirm your account. Try again in a moment.");
        }
      })
      .catch((error: Error) => setUnavailable(error.message));
  }, []);

  useEffect(() => {
    loadMe();
  }, [loadMe]);

  // Re-read the page when the player navigates with the drawer open.
  useEffect(() => {
    if (fullPage) return;
    let timer = 0;
    const refresh = () => setPage(capturePageContext());
    const observer = new MutationObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(refresh, 600);
    });
    const main = document.getElementById("main-content");
    if (main) observer.observe(main, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
    };
  }, [fullPage]);

  // Follow the answer as it streams only while the player is at the bottom.
  // Snapping down on every word fought anyone scrolling up to read, and on
  // phones the jumps shook the whole sheet.
  const stickRef = useRef(true);
  useEffect(() => {
    const el = bodyRef.current;
    if (el && stickRef.current) el.scrollTop = el.scrollHeight;
  }, [turns]);

  const updateTurn = useCallback(
    (key: string, patch: Partial<Turn> | ((t: Turn) => Partial<Turn>)) => {
      setTurns((all) =>
        all.map((t) =>
          t.key === key ? { ...t, ...(typeof patch === "function" ? patch(t) : patch) } : t
        )
      );
    },
    []
  );

  const applyFinal = useCallback(
    (key: string, d: AskAnswerPayload) => {
      if (d.convId) setConvId(d.convId);
      if (d.usage) setUsage(d.usage);
      updateTurn(key, (t) => ({
        streaming: false,
        status: null,
        answer: d.answer ?? (d.error ? "" : t.answer),
        citations: d.citations ?? [],
        areas: d.areas ?? [],
        followups: d.followups ?? [],
        answerId: Number(d.answerId || d.id || 0) || null,
        usedMcp: !!d.usedMcp,
        full: !!d.full,
        error: d.stopped ? "Stopped. This did not use any energy." : (d.error ?? null),
        retryable: false,
        upgrade: d.quota ? (d.upgrade ?? null) : null,
        extras: {
          vizBlocked: d.vizBlocked,
          reportUrl: d.reportUrl,
          liveSources: d.liveSources,
          conflicts: d.conflicts,
        },
        ratePrompt: d.ratePrompt?.text
          ? { text: d.ratePrompt.text, lowConfidence: !!d.ratePrompt.lowConfidence }
          : null,
        chargeNote: chargeLine(d.charge, d.usage ? askEnergy(d.usage).daily.limit : undefined),
      }));
      if (d.ack) updateTurn(key, (t) => ({ ack: t.ack ?? d.ack ?? null }));
      updateTurn(key, {
        proposedAction: d.proposedAction?.id ? d.proposedAction : null,
        offer: d.offer ?? null,
      });
      // Andy reacts to how it went, then settles.
      setFlash(finishMood(d));
      setAnswersLanded((n) => n + 1);
    },
    [updateTurn]
  );

  const submit = useCallback(
    async (text?: string, mode: AskMode = "auto") => {
      const q = (text ?? question).trim();
      if (busy || q.length < 5) return;
      const turn = newTurn(q);
      setTurns((all) => [...all, turn]);
      setQuestion("");
      stickRef.current = true;
      // On a phone, put the keyboard away so the answer gets the screen. Left
      // up, Safari pans the page under it and pushes the header off the top.
      if (window.matchMedia?.("(pointer: coarse)").matches) inputRef.current?.blur();
      setView("thread");
      setBusy(true);
      const controller = new AbortController();
      abortRef.current = controller;
      const reqId = clientReqId();
      reqIdRef.current = reqId;
      const context = sharePage ? capturePageContext() : null;
      if (context) setPage(context);
      const startedAt = Date.now();
      setStepMood("thinking");
      setQuietPeriods(0);
      setRest(null);
      lastActivityRef.current = startedAt;
      try {
        const result = await askQuestion(
          {
            question: q.slice(0, MAX_QUESTION),
            clientReqId: reqId,
            convId: convId ?? undefined,
            mode: "auto",
            ...(mode === "harder" ? { harder: true } : {}),
            length,
            // Ask reads live game data whenever the question needs it.
            useMcp: true,
            visualizations: true,
            game: "ahd",
            tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
            ...(context ? { pageContext: context } : {}),
          },
          controller.signal,
          (event) => {
            if (event.event === "meta" && event.data.convId) setConvId(event.data.convId);
            else if (event.event === "ack" && event.data.text) {
              const ack = event.data.text;
              updateTurn(turn.key, { ack });
              setFlash("nod");
            } else if (event.event === "status" && event.data.label) {
              const label = event.data.label;
              // The first real step ends the ack nod.
              setFlash(null);
              setStepMood(moodForStatus(label, event.data.phase));
              setQuietPeriods(0);
              updateTurn(turn.key, (t) => ({
                status: label,
                trail:
                  t.trail.length < 90 && t.trail.at(-1) !== label ? [...t.trail, label] : t.trail,
              }));
            } else if (event.event === "delta") {
              if (alertedRef.current !== turn.key) {
                alertedRef.current = turn.key;
                setAlerting(true);
                window.clearTimeout(alertTimerRef.current);
                alertTimerRef.current = window.setTimeout(() => setAlerting(false), ALERT_MS);
              }
              updateTurn(turn.key, (t) => ({ answer: t.answer + event.data }));
            }
          }
        );
        let payload = result.payload;
        let lost = false;
        const savedConv = result.convId ?? convId ?? undefined;
        if (result.dropped && !payload && savedConv) {
          // The stream died, but Ask may still be finishing. Look for the saved answer.
          updateTurn(turn.key, { status: "Reconnecting..." });
          payload = await recoverFinishedAnswer({
            convId: savedConv,
            question: q.slice(0, MAX_QUESTION),
            knownAnswerIds: new Set(
              turns.map((t) => t.answerId).filter((id): id is number => id !== null)
            ),
            signal: controller.signal,
          });
        }
        if (!payload && controller.signal.aborted) payload = { stopped: true };
        else if (!payload) lost = true;
        updateTurn(turn.key, { elapsedMs: Date.now() - startedAt });
        applyFinal(
          turn.key,
          payload ?? { error: "Ask lost the connection before that answer finished." }
        );
        if (lost) updateTurn(turn.key, { retryable: true });
      } catch (error) {
        applyFinal(
          turn.key,
          (error as Error).name === "AbortError"
            ? { stopped: true }
            : { error: "Ask is not responding. Try again in a moment." }
        );
      } finally {
        abortRef.current = null;
        reqIdRef.current = null;
        window.clearTimeout(alertTimerRef.current);
        setAlerting(false);
        setBusy(false);
        lastActivityRef.current = Date.now();
      }
    },
    [applyFinal, busy, convId, length, question, sharePage, turns, updateTurn]
  );

  const retry = useCallback(
    (failed: Turn) => {
      if (busy) return;
      setTurns((all) => all.filter((t) => t.key !== failed.key));
      void submit(failed.question);
    },
    [busy, submit]
  );

  const stop = useCallback(() => {
    const reqId = reqIdRef.current;
    if (reqId) askJson("ask/stop", { reqId }).catch(() => undefined);
    abortRef.current?.abort();
  }, []);

  const newThread = useCallback(() => {
    if (busy) return;
    setTurns([]);
    setConvId(null);
    setView("thread");
    inputRef.current?.focus();
  }, [busy]);

  const openConversation = useCallback(
    (id: string) => {
      if (busy) return;
      setView("thread");
      setConvId(id);
      setTurns([]);
      askJson<{
        turns?: Array<{
          question?: string;
          answer?: string;
          citations?: AskCitation[];
          areas?: string[];
          id?: number;
          used_mcp?: number | boolean;
          feedback_rating?: string | null;
        }>;
      }>(`conversation?id=${encodeURIComponent(id)}`)
        .then((d) =>
          setTurns(
            (d.turns ?? []).map((t) => ({
              ...newTurn(t.question ?? ""),
              answer: t.answer ?? "",
              streaming: false,
              status: null,
              citations: t.citations ?? [],
              areas: t.areas ?? [],
              answerId: t.id ?? null,
              usedMcp: !!t.used_mcp,
              feedback:
                t.feedback_rating === "up" || t.feedback_rating === "down"
                  ? t.feedback_rating
                  : null,
            }))
          )
        )
        .catch(() => setTurns([]));
    },
    [busy]
  );

  const feedback = useCallback(
    (turn: Turn, rating: "up" | "down", reason = "") => {
      if (!turn.answerId) return;
      updateTurn(turn.key, { feedback: rating });
      askJson("answer/feedback", { answerId: turn.answerId, rating, reason }).catch(() =>
        updateTurn(turn.key, { feedback: null })
      );
    },
    [updateTurn]
  );

  /** Make a public read-only link to this thread, as the Ask site's Share does. */
  const shareThread = useCallback(async (): Promise<string | null> => {
    if (!convId) return null;
    try {
      const d = await askJson<{ url?: string | null }>("conversation/share", { id: convId });
      const url = absoluteAskUrl(d.url ?? undefined);
      if (!url) return "Could not make a link";
      if (
        typeof navigator.share === "function" &&
        window.matchMedia?.("(pointer: coarse)").matches
      ) {
        await navigator.share({ title: "Ask Andy", url }).catch(() => undefined);
        return null;
      }
      await navigator.clipboard?.writeText(url);
      return "Link copied";
    } catch {
      return "Could not make a link";
    }
  }, [convId]);

  // Open the chat the address names, once.
  const openedInitialRef = useRef(false);
  useEffect(() => {
    if (!initialConvId || openedInitialRef.current) return;
    openedInitialRef.current = true;
    openConversation(initialConvId);
  }, [initialConvId, openConversation]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    if (!flash) return;
    // A one-shot reaction holds just long enough to play once.
    const state = ANDY_STATES[flash];
    const ms = state.loop ? 2500 : Math.max(700, (state.frames / state.fps) * 1000 + 150);
    const t = window.setTimeout(() => setFlash(null), ms);
    return () => window.clearTimeout(t);
  }, [flash]);

  const lastTurn = turns.at(-1);
  const answering = busy && !!lastTurn?.answer;
  const trailLength = lastTurn?.trail.length ?? 0;

  // A research step that runs long gets a rotation of waiting states.
  useEffect(() => {
    if (!busy || answering) return;
    const t = window.setInterval(() => setQuietPeriods((n) => n + 1), LONG_WAIT_MS);
    return () => window.clearInterval(t);
  }, [busy, answering, trailLength]);

  // Left alone with the drawer open, Andy yawns and dozes off.
  useEffect(() => {
    if (busy || rest) return;
    const t = window.setInterval(() => {
      if (Date.now() - lastActivityRef.current < IDLE_SLEEP_MS) return;
      setRest("yawn");
      window.clearTimeout(restTimerRef.current);
      restTimerRef.current = window.setTimeout(() => setRest("sleeping"), 1400);
    }, 5000);
    return () => window.clearInterval(t);
  }, [busy, rest]);

  useEffect(
    () => () => {
      window.clearTimeout(alertTimerRef.current);
      window.clearTimeout(restTimerRef.current);
    },
    []
  );

  const noteActivity = useCallback(() => {
    lastActivityRef.current = Date.now();
    if (rest !== "yawn" && rest !== "sleeping") return;
    window.clearTimeout(restTimerRef.current);
    setRest("waking");
    restTimerRef.current = window.setTimeout(() => setRest(null), 700);
  }, [rest]);

  const filed = useCallback(() => setFlash("celebrate"), []);

  // Questions to offer for what is on screen, fetched when the drawer opens and
  // when the player moves to another page. The static starters show meanwhile.
  const empty = turns.length === 0;
  const pageRef = useRef(page);
  useEffect(() => {
    pageRef.current = page;
  }, [page]);
  const pageKey = sharePage && page ? `${page.path}|${page.heading}` : "private";
  useEffect(() => {
    if (!empty) return;
    const controller = new AbortController();
    const t = window.setTimeout(() => {
      const context = sharePage ? pageRef.current : null;
      suggestQuestions(context ? { pageContext: context } : {}, controller.signal)
        .then((d) => setSuggested(cleanSuggestions(d.questions)))
        .catch(() => undefined);
    }, 400);
    return () => {
      window.clearTimeout(t);
      controller.abort();
    };
  }, [empty, pageKey, sharePage]);

  const andyMood = pickAndyMood({
    busy,
    answering,
    alerting,
    flash,
    stepMood,
    quietPeriods,
    typing: typing && !!question.trim(),
    rest,
  });
  const fallback = fullPage ? PAGE_STARTERS : STARTERS;
  const starters = suggested && suggested.length >= 3 ? suggested : fallback;

  const outOfEnergy = usage !== null && energySpent(usage);
  const lowEnergy = lowEnergyLine(usage);
  const fullPageUrl = convId ? `${ANDY_PAGE_PATH}?c=${encodeURIComponent(convId)}` : ANDY_PAGE_PATH;
  const toggleSharePage = () => {
    setSharePage(!sharePage);
    writeFlag(SHARE_KEY, !sharePage);
  };
  const headerButton =
    "inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-card-elevated hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-primary sm:h-8 sm:w-8";

  const threads = (
    <AskThreadList
      activeId={convId}
      refreshKey={answersLanded}
      onOpen={openConversation}
      onDeletedActive={newThread}
      onUsage={setUsage}
    />
  );
  const usageBars = <AskUsageBars usage={usage} planLabel={planLabel} upgrade={upgrade} />;
  const newChatButton = (
    <button
      type="button"
      onClick={newThread}
      className={headerButton}
      aria-label="New chat"
      title="New chat"
    >
      <Icon d={ICONS.plus} />
    </button>
  );
  const historyButton = (
    <button
      type="button"
      onClick={() => setView(view === "history" ? "thread" : "history")}
      className={`${headerButton} ${fullPage ? "lg:hidden" : ""} ${view === "history" ? "bg-card-elevated text-foreground" : ""}`}
      aria-label="Past chats"
      aria-pressed={view === "history"}
      title="Past chats"
    >
      <History className="h-4 w-4" aria-hidden />
    </button>
  );
  const column = fullPage ? "mx-auto w-full max-w-[720px]" : "";

  return (
    <div className="flex h-full min-h-0" onPointerDown={noteActivity} onKeyDown={noteActivity}>
      {fullPage && (
        <aside
          aria-label="Past chats"
          className="hidden w-72 shrink-0 flex-col overflow-y-auto border-r border-card-border/70 p-4 pt-7 lg:flex"
        >
          <button
            type="button"
            onClick={newThread}
            className="mb-3 flex min-h-[36px] items-center gap-2.5 rounded-lg px-2 text-body font-medium text-foreground hover:bg-card-elevated focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <Icon d={ICONS.plus} />
            New chat
          </button>
          {threads}
          <div className="mt-4 border-t border-card-border/70 pt-3">{usageBars}</div>
        </aside>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <header
          className={`flex min-h-[56px] items-center gap-0.5 px-3 pb-2 pt-3 sm:min-h-[48px] ${fullPage ? "lg:hidden" : ""}`}
          // On a phone the drawer is a sheet: a downward swipe on its header closes it.
          onTouchStart={(e) => {
            swipeRef.current = e.touches[0]?.clientY ?? null;
          }}
          onTouchEnd={(e) => {
            const start = swipeRef.current;
            swipeRef.current = null;
            const end = e.changedTouches[0]?.clientY;
            if (start !== null && end !== undefined && end - start > 80) onClose();
          }}
        >
          <div className="mr-auto flex min-w-0 items-center gap-2">
            {/* The empty drawer shows Andy large below, and a working one beside his step. */}
            {(turns.length > 0 || view === "history") && (
              <AndyWithAlert
                mood={busy && !answering ? "idle" : andyMood}
                alerting={alerting}
                avatar
                size={34}
              />
            )}
            {fullPage ? (
              <h1 className="text-body-lg font-semibold text-foreground">Andy</h1>
            ) : (
              <AndyMenu
                label="Andy menu"
                triggerClassName="inline-flex min-h-[44px] items-center gap-1 rounded-lg px-1.5 text-body-lg font-semibold tracking-tight text-foreground hover:bg-card-elevated focus:outline-none focus-visible:ring-2 focus-visible:ring-primary sm:min-h-[32px]"
                trigger={
                  <>
                    Andy
                    <ChevronDown className="h-4 w-4 text-muted" aria-hidden />
                  </>
                }
                items={[
                  { label: "Open full page", href: fullPageUrl },
                  {
                    label: `Move to the ${side === "right" ? "left" : "right"} side`,
                    onSelect: onSwapSide,
                  },
                ]}
              />
            )}
          </div>
          {historyButton}
          {newChatButton}
          {!embedded && !fullPage && (
            <button
              type="button"
              onClick={onClose}
              className={headerButton}
              aria-label="Close Andy"
              title="Close"
            >
              <Icon d={ICONS.close} />
            </button>
          )}
        </header>

        <div
          ref={bodyRef}
          onScroll={(e) => {
            const el = e.currentTarget;
            stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
          }}
          className={`min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3 ${fullPage ? "lg:pt-8" : ""}`}
        >
          <div className={`flex min-h-full flex-col ${column}`}>
            {unavailable && (
              <div className="mb-4 rounded-lg border border-card-border bg-card-elevated/50 px-3 py-2 text-body-sm text-foreground">
                {unavailable}
              </div>
            )}
            {view === "history" ? (
              <div className="flex flex-1 flex-col">
                {threads}
                <div className="mt-4 border-t border-card-border/70 pt-3">{usageBars}</div>
              </div>
            ) : turns.length === 0 ? (
              <div className={fullPage ? "my-auto" : "flex flex-1 flex-col"}>
                <AndyHome
                  mood={andyMood}
                  advice={advice}
                  starters={starters}
                  disabled={busy || outOfEnergy || !!unavailable}
                  wide={fullPage}
                  onAsk={(q) => void submit(q)}
                />
                {outOfEnergy && upgrade && <AskUpgradeCard offer={upgrade} />}
              </div>
            ) : (
              <div className="space-y-8">
                {turns.map((t) => (
                  <TurnView
                    key={t.key}
                    turn={t}
                    canShare={!!convId && !t.streaming}
                    canAsk={!busy && !outOfEnergy && !unavailable}
                    onAsk={(q, mode) => void submit(q, mode)}
                    fullLeft={usage?.full?.left ?? 0}
                    onRetry={retry}
                    onFeedback={feedback}
                    onShare={shareThread}
                    onFiled={filed}
                    andy={
                      t === lastTurn && busy ? (
                        <AndyWithAlert mood={andyMood} alerting={alerting} scale={2} />
                      ) : undefined
                    }
                  />
                ))}
              </div>
            )}
          </div>
        </div>

        <form
          className="px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-2"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <div className={column}>
            <div className="rounded-2xl border border-card-border bg-background shadow-sm focus-within:border-primary focus-within:ring-1 focus-within:ring-primary">
              {sharePage && !fullPage && (
                <div className="flex items-center gap-1.5 pl-3 pr-1.5 pt-1.5 text-body-sm text-muted">
                  <Icon d={ICONS.page} className="h-3.5 w-3.5 shrink-0" />
                  <span
                    className="min-w-0 flex-1 truncate"
                    title="Andy reads this page when you ask"
                  >
                    {page ? pageLabel(page) : "This page"}
                  </span>
                  <button
                    type="button"
                    onClick={toggleSharePage}
                    aria-label="Stop reading this page"
                    title="Stop reading this page"
                    className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-primary sm:h-7 sm:w-7"
                  >
                    <Icon d={ICONS.close} className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}
              <textarea
                ref={inputRef}
                onFocus={() => setTyping(true)}
                onBlur={() => setTyping(false)}
                value={question}
                onChange={(e) => {
                  setQuestion(e.target.value.slice(0, MAX_QUESTION));
                  noteActivity();
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void submit();
                  }
                }}
                rows={turns.length ? 1 : 2}
                placeholder={turns.length ? "Ask a follow-up" : "Ask Andy"}
                aria-label="Your question"
                // 16px on phones: iOS zooms into any focused field smaller than that.
                className="block min-h-[40px] w-full resize-none bg-transparent px-3 pt-2 text-body-lg text-foreground placeholder:text-muted focus:outline-none sm:text-body"
              />
              <div className="flex items-center gap-1 px-1.5 pb-1.5">
                <AndyMenu
                  label="Answer options"
                  opens="up"
                  triggerClassName={headerButton}
                  trigger={<Icon d={ICONS.plus} />}
                  items={[
                    ...(fullPage
                      ? []
                      : [
                          {
                            label: "Read this page",
                            checked: sharePage,
                            onSelect: toggleSharePage,
                          },
                        ]),
                    {
                      label: "Short answers",
                      checked: length === "concise",
                      onSelect: () => setLength(length === "concise" ? "standard" : "concise"),
                    },
                  ]}
                />
                {lowEnergy && (
                  <button
                    type="button"
                    onClick={() => setView("history")}
                    className="min-w-0 truncate rounded-md px-1 text-body-sm text-muted hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  >
                    {lowEnergy}
                  </button>
                )}
                <span className="ml-auto">
                  {busy ? (
                    <button
                      type="button"
                      onClick={stop}
                      className="inline-flex h-11 w-11 items-center justify-center rounded-full bg-foreground text-background focus:outline-none focus-visible:ring-2 focus-visible:ring-primary sm:h-8 sm:w-8"
                      aria-label="Stop"
                      title="Stop"
                    >
                      <Icon d={ICONS.stop} />
                    </button>
                  ) : (
                    <button
                      type="submit"
                      disabled={question.trim().length < 5 || !!unavailable}
                      className="inline-flex h-11 w-11 items-center justify-center rounded-full bg-primary text-primary-foreground transition-opacity focus:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:bg-card-elevated disabled:text-muted sm:h-8 sm:w-8"
                      aria-label="Ask"
                      title="Ask"
                    >
                      <Icon d={ICONS.send} />
                    </button>
                  )}
                </span>
              </div>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
