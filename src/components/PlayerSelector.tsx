"use client";
import { displayCanadianRegionCode } from "@/lib/countries/ca/regionCodes";

import { useState, useEffect, useRef } from "react";
import Image from "next/image";
import { useDebounce } from "@/hooks/useDebounce";
import { bypassNextImageOptimization } from "@/lib/images/bypassImageOptimization";

interface SearchResult {
  id: string;
  userId: string | null;
  name: string;
  username: string | null;
  discordUsername: string | null;
  party: string;
  homeState: string;
  avatarUrl?: string;
  currentOffice: string | null;
}

interface PlayerSelectorProps {
  onSelect: (character: SearchResult) => void;
  placeholder?: string;
  excludeIds?: string[];
  partyFilter?: string;
  countryId?: string;
  className?: string;
}

export function PlayerSelector({
  onSelect,
  placeholder = "Search for a player...",
  excludeIds = [],
  partyFilter,
  countryId,
  className = "",
}: PlayerSelectorProps) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [isOpen, setIsOpen] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);

  const inputRef = useRef<HTMLInputElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const debouncedQuery = useDebounce(query, 300);
  const exclude = excludeIds.join(",");
  const params = new URLSearchParams({
    q: debouncedQuery,
    limit: "3",
    ...(partyFilter && { party: partyFilter }),
    ...(countryId && { countryId }),
    ...(exclude && { exclude }),
  });
  const searchUrl = debouncedQuery.length >= 2 ? `/api/characters/search?${params}` : null;
  const [previousUrl, setPreviousUrl] = useState(searchUrl);
  const [completedUrl, setCompletedUrl] = useState<string | null>(null);
  if (previousUrl !== searchUrl) {
    setPreviousUrl(searchUrl);
    setCompletedUrl(null);
    if (!searchUrl) {
      setResults([]);
      setIsOpen(false);
    }
  }
  const isLoading = searchUrl !== null && completedUrl !== searchUrl;

  useEffect(() => {
    if (!searchUrl) return;
    const controller = new AbortController();
    const { signal } = controller;

    async function search(url: string) {
      try {
        const res = await fetch(url, { signal });
        const data = await res.json();
        if (signal.aborted) return;
        setResults(data.results || []);
        setIsOpen(data.results?.length > 0);
        setSelectedIndex(0);
      } catch (error) {
        if (signal.aborted) return;
        console.error("Failed to search characters:", error);
        setResults([]);
      } finally {
        if (!signal.aborted) setCompletedUrl(searchUrl);
      }
    }

    void search(searchUrl);
    return () => controller.abort();
  }, [searchUrl]);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    }

    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  function handleSelect(character: SearchResult) {
    onSelect(character);
    setQuery(character.name);
    setIsOpen(false);
    setResults([]);
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (!isOpen || results.length === 0) return;

    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        setSelectedIndex((prev) => (prev + 1) % results.length);
        break;
      case "ArrowUp":
        e.preventDefault();
        setSelectedIndex((prev) => (prev - 1 + results.length) % results.length);
        break;
      case "Enter":
        e.preventDefault();
        if (results[selectedIndex]) {
          handleSelect(results[selectedIndex]);
        }
        break;
      case "Escape":
        setIsOpen(false);
        break;
    }
  }

  return (
    <div ref={containerRef} className={`relative ${className}`}>
      <div className="relative">
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={handleKeyDown}
          onFocus={() => results.length > 0 && setIsOpen(true)}
          placeholder={placeholder}
          className="w-full px-4 py-2.5 rounded-lg border border-card-border bg-card text-foreground placeholder:text-muted focus:outline-none focus:ring-2 focus:ring-primary/50"
        />

        {isLoading && (
          <div className="absolute right-3 top-1/2 -translate-y-1/2">
            <div className="w-4 h-4 border-2 border-primary/30 border-t-primary rounded-full animate-spin" />
          </div>
        )}
      </div>

      {isOpen && results.length > 0 && (
        <div className="absolute z-50 w-full mt-2 rounded-lg border border-card-border bg-card shadow-modal overflow-hidden">
          {results.map((result, idx) => (
            <button
              key={result.id}
              onClick={() => handleSelect(result)}
              onMouseEnter={() => setSelectedIndex(idx)}
              className={`
                w-full px-4 py-3 flex items-center gap-3 text-left transition-colors
                ${idx === selectedIndex ? "bg-primary/10" : "hover:bg-card-elevated"}
                ${idx !== results.length - 1 ? "border-b border-card-border" : ""}
              `}
            >
              {result.avatarUrl ? (
                <Image
                  src={result.avatarUrl}
                  alt={result.name}
                  width={40}
                  height={40}
                  className="rounded-lg object-cover border border-card-border"
                  unoptimized={bypassNextImageOptimization(result.avatarUrl)}
                />
              ) : (
                <div className="w-10 h-10 rounded-lg bg-primary/20 flex items-center justify-center border border-card-border">
                  <span className="text-heading font-bold text-primary">
                    {result.name[0].toUpperCase()}
                  </span>
                </div>
              )}

              <div className="flex-1 min-w-0">
                <div className="font-semibold text-foreground truncate">{result.name}</div>
                <div className="text-body-sm text-muted flex items-center gap-2">
                  <span>{result.party}</span>
                  <span>•</span>
                  <span>{displayCanadianRegionCode(result.homeState)}</span>
                </div>
                <div className="text-body-sm text-muted/60 flex items-center gap-2 mt-0.5">
                  {result.username && <span>@{result.username}</span>}
                  {result.discordUsername && (
                    <>
                      <span>•</span>
                      <span className="text-indigo-400/60">{result.discordUsername}</span>
                    </>
                  )}
                </div>
              </div>

              {result.currentOffice && (
                <div className="text-body-sm px-2 py-1 rounded bg-card-elevated text-muted border border-card-border">
                  {result.currentOffice}
                </div>
              )}
            </button>
          ))}
        </div>
      )}

      {isOpen && results.length === 0 && query.length >= 2 && !isLoading && (
        <div className="absolute z-50 w-full mt-2 rounded-lg border border-card-border bg-card shadow-modal p-4 text-center text-muted text-body">
          No players found matching &quot;{query}&quot;
        </div>
      )}
    </div>
  );
}
