"use client";

import { useState, useEffect, useCallback, useId, useRef, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  ArrowRight,
  Banknote,
  BookOpen,
  Building2,
  ChartColumn,
  ChevronRight,
  Coins,
  FileText,
  Landmark,
  LoaderCircle,
  MapPin,
  Search,
  Shield,
  UserRound,
  Vote,
} from "lucide-react";
import type { SearchResult } from "@/lib/search/types";
import { UNIVERSAL_SEARCH_DROPDOWN_ATTR } from "./universalSearchDom";

interface UniversalSearchProps {
  // When true, focus the input on transition — used by the navbar to grab focus
  // once the leftward reveal animation plays so the user can type immediately.
  open?: boolean;
  onNavigate?: () => void;
}

// Message ids under nav.search.types, resolved via t() at render time.
const TYPE_LABEL_KEY: Record<SearchResult["type"], string> = {
  politician: "search.types.politician",
  corporation: "search.types.corporation",
  seat: "search.types.seat",
  region: "search.types.region",
  election: "search.types.election",
  bill: "search.types.bill",
  page: "search.types.page",
  commodity: "search.types.commodity",
  currency: "search.types.currency",
  bond: "search.types.bond",
  admin: "search.types.admin",
};

const RESULT_ICON = {
  politician: UserRound,
  corporation: Building2,
  seat: Landmark,
  region: MapPin,
  election: Vote,
  bill: FileText,
  page: BookOpen,
  commodity: ChartColumn,
  currency: Coins,
  bond: Banknote,
  admin: Shield,
} satisfies Record<SearchResult["type"], typeof Search>;

export function UniversalSearch({ open, onNavigate }: UniversalSearchProps = {}) {
  const t = useTranslations("nav");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [isOpen, setIsOpen] = useState(false);
  const [focusedIndex, setFocusedIndex] = useState(-1);
  const [dropdownPosition, setDropdownPosition] = useState({
    top: 0,
    left: 0,
    width: 0,
    maxHeight: 448,
    above: false,
  });
  const [portalContainer, setPortalContainer] = useState<Element | null>(null);

  const router = useRouter();
  const resultListId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const debounceTimerRef = useRef<NodeJS.Timeout | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const keyboardSelectionRef = useRef(false);
  const attachInput = useCallback((input: HTMLInputElement | null) => {
    inputRef.current = input;
    setPortalContainer(input ? (input.closest('[role="dialog"]') ?? document.body) : null);
  }, []);

  useEffect(() => {
    if (open) {
      inputRef.current?.focus();
    }
  }, [open]);

  // Debounced search effect
  useEffect(() => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }
    abortControllerRef.current?.abort();
    keyboardSelectionRef.current = false;

    if (query.trim().length < 2) {
      setResults([]);
      setLoading(false);
      return;
    }

    setLoading(true);

    debounceTimerRef.current = setTimeout(async () => {
      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;
      try {
        const response = await fetch(`/api/search/universal?q=${encodeURIComponent(query)}`, {
          signal: controller.signal,
        });
        const data = await response.json();
        if (controller.signal.aborted) return;
        setResults(data.results || []);
        setFocusedIndex(-1);
      } catch (error) {
        if ((error as { name?: string })?.name === "AbortError") return;
        console.error("Search failed:", error);
        setResults([]);
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, 300);

    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
      abortControllerRef.current?.abort();
    };
  }, [query]);

  // Keep popups inside a surrounding dialog so the mobile drawer cannot cover
  // them or hide them from assistive technology. Otherwise portal into <body>.
  // Fixed positioning is viewport-relative. Clamp into the viewport so the
  // dropdown never overflows left/right on narrow screens or near the edge.
  useEffect(() => {
    if (!isOpen || !inputRef.current) return;
    const computePosition = () => {
      const input = inputRef.current;
      if (!input) return;
      const rect = input.getBoundingClientRect();
      const viewport = window.visualViewport;
      const viewportWidth = viewport?.width ?? window.innerWidth;
      const viewportTop = viewport?.offsetTop ?? 0;
      const viewportBottom = viewportTop + (viewport?.height ?? window.innerHeight);
      const margin = 8;
      const width = Math.min(Math.max(rect.width, 400), viewportWidth - margin * 2);
      let left = rect.left;
      if (left + width > viewportWidth - margin) left = viewportWidth - width - margin;
      if (left < margin) left = margin;
      const below = viewportBottom - rect.bottom - margin * 2;
      const above = rect.top - viewportTop - margin * 2;
      const placeAbove = below < 180 && above > below;
      setDropdownPosition({
        top: placeAbove ? rect.top - margin : rect.bottom + margin,
        left,
        width,
        maxHeight: Math.min(448, Math.max(0, placeAbove ? above : below)),
        above: placeAbove,
      });
    };
    computePosition();
    const revealPositionTimer = window.setTimeout(computePosition, 320);
    window.addEventListener("scroll", computePosition, true);
    window.addEventListener("resize", computePosition, true);
    window.visualViewport?.addEventListener("resize", computePosition);
    return () => {
      window.clearTimeout(revealPositionTimer);
      window.removeEventListener("scroll", computePosition, true);
      window.removeEventListener("resize", computePosition, true);
      window.visualViewport?.removeEventListener("resize", computePosition);
    };
  }, [isOpen, open, results.length]);

  // Click outside handler
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      const target = event.target as Node;
      if (dropdownRef.current?.contains(target) || inputRef.current?.contains(target)) return;
      setIsOpen(false);
    }

    document.addEventListener("mousedown", handleClickOutside);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, []);

  const submitSearch = () => {
    const submittedQuery = query.trim();
    if (!submittedQuery) return;
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    abortControllerRef.current?.abort();
    setIsOpen(false);
    setFocusedIndex(-1);
    setQuery("");
    router.push(`/search?q=${encodeURIComponent(submittedQuery)}`);
    onNavigate?.();
  };

  const handleResultClick = (href: string) => {
    router.push(href);
    setIsOpen(false);
    setFocusedIndex(-1);
    setQuery("");
    keyboardSelectionRef.current = false;
    onNavigate?.();
  };

  const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      if (isOpen) {
        event.preventDefault();
        setIsOpen(false);
        setFocusedIndex(-1);
        keyboardSelectionRef.current = false;
      }
      return;
    }

    if (event.key === "ArrowDown" && results.length > 0) {
      event.preventDefault();
      keyboardSelectionRef.current = true;
      setIsOpen(true);
      setFocusedIndex((previous) => (previous + 1) % results.length);
      return;
    }

    if (event.key === "ArrowUp" && results.length > 0) {
      event.preventDefault();
      keyboardSelectionRef.current = true;
      setIsOpen(true);
      setFocusedIndex((previous) => (previous <= 0 ? results.length - 1 : previous - 1));
      return;
    }

    if (event.key === "Enter") {
      event.preventDefault();
      const selectedResult = keyboardSelectionRef.current ? results[focusedIndex] : undefined;
      if (selectedResult) handleResultClick(selectedResult.href);
      else submitSearch();
    }
  };

  useEffect(() => {
    if (isOpen && keyboardSelectionRef.current && focusedIndex >= 0) {
      document
        .getElementById(`${resultListId}-result-${focusedIndex}`)
        ?.scrollIntoView?.({ block: "nearest" });
    }
  }, [focusedIndex, isOpen, resultListId]);

  return (
    <div className="relative w-full">
      <div className="relative">
        <Search
          className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted"
          aria-hidden="true"
        />
        <input
          ref={attachInput}
          type="text"
          value={query}
          maxLength={200}
          onChange={(e) => {
            keyboardSelectionRef.current = false;
            setFocusedIndex(-1);
            setResults([]);
            setIsOpen(true);
            setQuery(e.target.value);
          }}
          onFocus={() => setIsOpen(true)}
          onClick={() => setIsOpen(true)}
          onKeyDown={handleInputKeyDown}
          placeholder={t("search.placeholder")}
          aria-label={t("search.ariaLabel")}
          role="combobox"
          aria-expanded={isOpen && results.length > 0}
          aria-controls={isOpen && results.length ? `${resultListId}-results` : undefined}
          aria-activedescendant={
            isOpen && focusedIndex >= 0 ? `${resultListId}-result-${focusedIndex}` : undefined
          }
          aria-autocomplete="list"
          // text-body-lg (16px) on mobile prevents iOS Safari from auto-zooming
          // into the input on focus; text-body (14px) keeps the desktop density.
          className="w-full rounded-lg border border-card-border bg-card py-1.5 pl-9 pr-9 text-body-lg text-foreground placeholder:text-muted focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20 md:text-body"
        />
        {loading && (
          <LoaderCircle
            className="absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-muted"
            aria-hidden="true"
          />
        )}
      </div>
      {portalContainer &&
        isOpen &&
        createPortal(
          <div
            ref={dropdownRef}
            {...{ [UNIVERSAL_SEARCH_DROPDOWN_ATTR]: "" }}
            className="fixed z-[60] flex flex-col overflow-hidden rounded-xl border border-card-border bg-card text-foreground shadow-modal"
            style={{
              top: dropdownPosition.top,
              left: dropdownPosition.left,
              width: dropdownPosition.width,
              maxHeight: dropdownPosition.maxHeight,
              transform: dropdownPosition.above ? "translateY(-100%)" : undefined,
            }}
          >
            {results.length > 0 ? (
              <>
                <div className="flex items-center justify-between border-b border-card-border px-4 py-2.5 text-body-sm text-muted">
                  <span className="font-semibold">{t("search.topMatches")}</span>
                  <span>{t("search.resultCount", { count: results.length })}</span>
                </div>
                <div
                  role="listbox"
                  aria-label={t("search.resultsRegion")}
                  id={`${resultListId}-results`}
                  className="min-h-0 overflow-y-auto overscroll-contain p-1"
                >
                  {results.map((result, index) => {
                    const Icon = RESULT_ICON[result.type];
                    return (
                      <button
                        key={`${result.type}-${result.id}`}
                        id={`${resultListId}-result-${index}`}
                        role="option"
                        aria-selected={index === focusedIndex}
                        onClick={() => handleResultClick(result.href)}
                        onMouseEnter={() => {
                          keyboardSelectionRef.current = false;
                          setFocusedIndex(index);
                        }}
                        className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left hover:bg-card-muted ${index === focusedIndex ? "bg-card-muted" : ""}`}
                      >
                        <span
                          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-card-border bg-card-elevated ${result.type === "admin" ? "text-red-400" : "text-muted"}`}
                        >
                          <Icon className="h-4 w-4" aria-hidden="true" />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-body font-semibold">
                            {result.title}
                          </span>
                          <span className="block truncate text-body-sm text-muted">
                            {t(TYPE_LABEL_KEY[result.type])}
                            {result.subtitle && <> · {result.subtitle}</>}
                          </span>
                        </span>
                        <ChevronRight className="h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
                      </button>
                    );
                  })}
                </div>
              </>
            ) : !query.trim() ? (
              <div className="overflow-y-auto p-3">
                <p className="mb-2 px-1 text-body-sm font-semibold text-muted">
                  {t("search.trySearchingFor")}
                </p>
                <div className="flex flex-wrap gap-2">
                  {[
                    "Nicola Sturgeon",
                    "General Electric",
                    "California",
                    "Parliament",
                    "Texas",
                    "Bond Markets",
                    "FTSE 100",
                    "Legislation",
                  ].map((example) => (
                    <button
                      key={example}
                      onClick={() => {
                        setQuery(example);
                        inputRef.current?.focus();
                      }}
                      className="rounded-lg border border-card-border bg-card-elevated px-3 py-2 text-body-sm text-foreground hover:bg-card-muted"
                    >
                      {example}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <p role="status" className="px-4 py-3 text-body text-muted">
                {loading
                  ? t("search.searching")
                  : query.trim().length < 2
                    ? t("search.minimumQuery")
                    : t("search.noResults", { query })}
              </p>
            )}
            {query.trim() && (
              <button
                type="button"
                onClick={submitSearch}
                className="flex shrink-0 items-center justify-between gap-2 border-t border-card-border bg-card-elevated px-4 py-3 text-left text-body font-semibold text-foreground hover:bg-card-muted"
              >
                <span className="truncate">{t("search.searchAll", { query: query.trim() })}</span>
                <ArrowRight className="h-4 w-4 shrink-0" aria-hidden="true" />
              </button>
            )}
          </div>,
          portalContainer
        )}
    </div>
  );
}
