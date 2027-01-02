"use client";

import { Info } from "lucide-react";
import { useId, type CSSProperties } from "react";
import { InfoTooltip } from "@/components/InfoTooltip";
import { Slider } from "@/components/ui/Slider";
import { nearestStop, trackPosition } from "@/lib/corporations/rules/controlPanel";

export interface DecisionMark {
  /** Value on the same scale as the stops. */
  at: number;
  label: string;
}

/** One end of a slider. */
export interface DecisionPole {
  label: string;
  /** Two or three words on going all the way. Ends without them live in the tooltip only. */
  short?: string;
  /** What going all the way does, in the tooltip. */
  means: string;
}

interface DecisionSliderProps {
  name: string;
  /** What the setting is for, behind the info icon together with what each end means. */
  about: string;
  left?: DecisionPole;
  right?: DecisionPole;
  /** Every value the slider can rest on, in left-to-right order. */
  stops: readonly number[];
  value: number;
  saved: number;
  onChange: (value: number) => void;
  /** The setting in words, shown beside the name and read out by screen readers. */
  format: (value: number) => string;
  /** One short line, only for something the name and value cannot say. */
  note?: string;
  /** Value the fill grows from, for a slider with a neutral point. */
  neutral?: number;
  /** Limits worth seeing before crossing them. */
  marks?: readonly DecisionMark[];
  /** Draws every stop, for a choice between a few named steps. */
  stepped?: boolean;
  disabled?: boolean;
}

/** Slimmer than the site-wide slider, to sit in rows as dense as the tables around it. */
const TRACK = { "--slider-thumb-size": "16px", "--slider-track-height": "4px" } as CSSProperties;
const at = (share: number) => `calc(8px + ${share} * (100% - 16px))`;

function Pole({ label, short, right = false }: DecisionPole & { right?: boolean }) {
  return (
    <span className={right ? "text-right" : undefined}>
      <span className="font-medium text-foreground">{label}</span>
      {short && `, ${short}`}
    </span>
  );
}

/** One company decision on one line: what it is, what each end means, and where it is set. */
export function DecisionSlider({
  name,
  about,
  left,
  right,
  stops,
  value,
  saved,
  onChange,
  format,
  note,
  neutral,
  marks = [],
  stepped = false,
  disabled = false,
}: DecisionSliderProps) {
  const id = useId();
  const index = nearestStop(stops, value);
  const changed = value !== saved;
  const savedAt = changed ? trackPosition(stops, saved) : null;
  const placed = marks
    .map((mark) => ({ ...mark, share: trackPosition(stops, mark.at) }))
    .filter((mark): mark is DecisionMark & { share: number } => mark.share !== null);

  return (
    <div
      className={`min-w-0 border-b border-card-border/60 py-2 last:border-b-0 ${disabled ? "opacity-50" : ""}`}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          <label htmlFor={id} className="text-body-sm font-medium text-foreground">
            {name}
          </label>
          <InfoTooltip
            width={280}
            trigger={
              <button
                type="button"
                aria-label={`About ${name}`}
                className="flex h-6 w-6 items-center justify-center text-muted hover:text-foreground"
              >
                <Info className="h-3.5 w-3.5" aria-hidden />
              </button>
            }
          >
            <div className="space-y-1.5 text-body-sm text-muted">
              <p>{about}</p>
              {[left, right].map(
                (pole) =>
                  pole && (
                    <p key={pole.label}>
                      <span className="font-medium text-foreground">{pole.label}:</span>{" "}
                      {pole.means}
                    </p>
                  )
              )}
            </div>
          </InfoTooltip>
        </div>
        <span
          className={`text-right text-body-sm font-medium tabular-nums ${changed ? "text-primary-ink" : "text-foreground"}`}
        >
          {format(value)}
        </span>
      </div>

      <div className="relative flex h-6 items-center">
        <Slider
          id={id}
          min={0}
          max={stops.length - 1}
          step={1}
          value={index}
          fillFrom={neutral === undefined ? undefined : nearestStop(stops, neutral)}
          disabled={disabled}
          aria-valuetext={format(value)}
          onChange={(event) => onChange(stops[Number(event.target.value)])}
          style={TRACK}
          className="w-full disabled:cursor-not-allowed"
        />
        {stepped &&
          stops.map((stop, i) =>
            i === index ? null : (
              <span
                key={stop}
                aria-hidden
                className="pointer-events-none absolute h-1 w-1 -translate-x-1/2 rounded-full bg-muted"
                style={{ left: at(i / (stops.length - 1)) }}
              />
            )
          )}
        {savedAt !== null && (
          <span
            aria-hidden
            title={`Now: ${format(saved)}`}
            className="pointer-events-none absolute h-2.5 w-2.5 -translate-x-1/2 rounded-full border-2 border-muted bg-background"
            style={{ left: at(savedAt) }}
          />
        )}
        {placed.map((mark) => (
          <span
            key={mark.label}
            aria-hidden
            className="pointer-events-none absolute h-3.5 w-0.5 -translate-x-1/2 bg-warning"
            style={{ left: at(mark.share) }}
          />
        ))}
      </div>

      {left?.short && right?.short && (
        <div className="flex justify-between gap-4 text-body-sm text-muted">
          <Pole {...left} />
          <Pole {...right} right />
        </div>
      )}

      {(note || placed.length > 0) && (
        <p className="mt-1 text-body-sm text-foreground">
          {note}
          {placed.map((mark) => (
            <span key={mark.label} className="ml-3 inline-flex items-center gap-1.5 first:ml-0">
              <span aria-hidden className="h-3 w-0.5 bg-warning" />
              {mark.label}
            </span>
          ))}
        </p>
      )}
    </div>
  );
}
