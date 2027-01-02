"use client";

import { ArrowLeft, ArrowRight } from "lucide-react";
import { useId } from "react";
import { Slider } from "@/components/ui/Slider";
import { nearestStop, trackPosition } from "@/lib/corporations/rules/controlPanel";

export interface DecisionMark {
  /** Value on the same scale as the stops. */
  at: number;
  label: string;
}

/** One end of a slider: its name, and what you get by going all the way. */
export interface DecisionPole {
  label: string;
  means: string;
}

interface DecisionSliderProps {
  name: string;
  left: DecisionPole;
  right: DecisionPole;
  /** Every value the slider can rest on, in left-to-right order. */
  stops: readonly number[];
  value: number;
  saved: number;
  onChange: (value: number) => void;
  /** The setting in words, shown under the track and read out by screen readers. */
  format: (value: number) => string;
  /** One short line on what the setting does. */
  note?: string;
  /** Value the fill grows from, for a slider with a neutral point. */
  neutral?: number;
  /** Limits worth seeing before crossing them. */
  marks?: readonly DecisionMark[];
  /** Draws every stop, for a choice between a few named steps. */
  stepped?: boolean;
  disabled?: boolean;
}

const at = (share: number) => `calc(11px + ${share} * (100% - 22px))`;

/** One company decision on one line: what it is, what each end means, and where it is set. */
export function DecisionSlider({
  name,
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
    <div className={`min-w-0 ${disabled ? "opacity-50" : ""}`}>
      <div className="flex items-baseline justify-between gap-2">
        <label htmlFor={id} className="text-body font-semibold text-foreground">
          {name}
        </label>
        <span
          className={`text-right text-body font-semibold tabular-nums ${changed ? "text-primary-ink" : "text-foreground"}`}
        >
          {format(value)}
        </span>
      </div>

      <div className="relative mt-2 flex h-6 items-center">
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
          className="w-full disabled:cursor-not-allowed"
        />
        {stepped &&
          stops.map((stop, i) =>
            i === index ? null : (
              <span
                key={stop}
                aria-hidden
                className="pointer-events-none absolute h-1.5 w-1.5 -translate-x-1/2 rounded-full bg-muted"
                style={{ left: at(i / (stops.length - 1)) }}
              />
            )
          )}
        {savedAt !== null && (
          <span
            aria-hidden
            title={`Now: ${format(saved)}`}
            className="pointer-events-none absolute h-3.5 w-3.5 -translate-x-1/2 rounded-full border-2 border-muted bg-background"
            style={{ left: at(savedAt) }}
          />
        )}
        {placed.map((mark) => (
          <span
            key={mark.label}
            aria-hidden
            className="pointer-events-none absolute h-5 w-0.5 -translate-x-1/2 bg-warning"
            style={{ left: at(mark.share) }}
          />
        ))}
      </div>

      {(note || placed.length > 0) && (
        <p className="mt-1 text-body-sm text-foreground">
          {note}
          {placed.map((mark) => (
            <span key={mark.label} className="ml-2 inline-flex items-center gap-1.5 first:ml-0">
              <span aria-hidden className="h-3 w-0.5 bg-warning" />
              {mark.label}
            </span>
          ))}
        </p>
      )}

      <div className="mt-1 grid grid-cols-2 gap-6 text-body-sm text-muted">
        <div>
          <span className="inline-flex items-center gap-1 font-medium text-foreground">
            <ArrowLeft className="h-3.5 w-3.5 shrink-0" aria-hidden />
            {left.label}
          </span>
          <p>{left.means}</p>
        </div>
        <div className="text-right">
          <span className="inline-flex items-center gap-1 font-medium text-foreground">
            {right.label}
            <ArrowRight className="h-3.5 w-3.5 shrink-0" aria-hidden />
          </span>
          <p>{right.means}</p>
        </div>
      </div>
    </div>
  );
}
