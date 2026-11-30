"use client";

import { POLICY_INTEGER_AXIS_RANGE } from "@/lib/utils/politics";
import type { CaucusListEntry } from "./caucusTypes";

interface Position {
  economic: number;
  social: number;
}

/** A shared point represents caucuses with exactly the same declaration. */
export function CaucusCompass({
  party,
  caucuses,
}: {
  party: Position;
  caucuses: CaucusListEntry[];
}) {
  const declared = caucuses.filter((c) => c.ideology != null);
  if (declared.length === 0) return null;

  const groups = new Map<
    string,
    { position: Position; caucuses: CaucusListEntry[]; number: number }
  >();
  for (const caucus of declared) {
    const position = caucus.ideology!;
    const key = `${position.economic},${position.social}`;
    const group = groups.get(key);
    if (group) group.caucuses.push(caucus);
    else groups.set(key, { position, caucuses: [caucus], number: groups.size + 1 });
  }
  const range = POLICY_INTEGER_AXIS_RANGE;
  const x = (n: number) => ((n + range) / (range * 2)) * 100;
  const y = (n: number) => ((range - n) / (range * 2)) * 100;
  const px = x(party.economic);
  const py = y(party.social);

  return (
    <section
      className="rounded-lg border border-card-border bg-card p-4"
      aria-label="Caucus ideology and national party"
    >
      <h3 className="text-body-lg font-semibold">Caucus ideology and national party</h3>
      <p className="text-body-sm text-muted">
        Declared positions; caucuses without a declaration are omitted. Caucuses at the same
        position share a numbered marker.
      </p>
      <div className="mt-4 flex flex-wrap items-start gap-5">
        <div className="relative aspect-square w-full max-w-[320px] overflow-hidden rounded-md border border-card-border bg-card-elevated/40">
          <div className="absolute inset-0 grid grid-cols-2 grid-rows-2" aria-hidden="true">
            <div className="bg-foreground/[0.035]" />
            <div />
            <div />
            <div className="bg-foreground/[0.035]" />
          </div>
          <div
            className="pointer-events-none absolute inset-2 flex flex-col justify-between text-body-sm font-semibold text-foreground/45"
            aria-hidden="true"
          >
            <div className="flex justify-between">
              <span>Left · Trad.</span>
              <span>Right · Trad.</span>
            </div>
            <div className="flex justify-between">
              <span>Left · Lib.</span>
              <span>Right · Lib.</span>
            </div>
          </div>
          <svg
            viewBox="-5 -5 110 110"
            className="absolute inset-0 h-full w-full"
            aria-hidden="true"
          >
            <path
              d="M 50 0 V 100 M 0 50 H 100"
              stroke="currentColor"
              strokeOpacity="0.2"
              strokeWidth="0.4"
            />
            {!groups.has(`${party.economic},${party.social}`) && (
              <g>
                <circle
                  cx={px}
                  cy={py}
                  r="4.5"
                  fill="var(--color-primary)"
                  stroke="white"
                  strokeWidth="0.8"
                />
                <text
                  x={px}
                  y={py + 2}
                  textAnchor="middle"
                  fontSize="6"
                  fontWeight="bold"
                  fill="white"
                >
                  P
                </text>
              </g>
            )}
            {[...groups.values()].map((group) => {
              const gx = x(group.position.economic);
              const gy = y(group.position.social);
              const coincides = gx === px && gy === py;
              const color = group.caucuses.length === 1 ? group.caucuses[0].color : "#52525b";
              return (
                <g key={group.number}>
                  <circle cx={gx} cy={gy} r="4.5" fill={color} stroke="white" strokeWidth="0.8" />
                  <text
                    x={gx}
                    y={gy + 2}
                    textAnchor="middle"
                    fontSize={coincides ? "4" : "6"}
                    fontWeight="bold"
                    fill="white"
                  >
                    {coincides ? `P·${group.number}` : group.number}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
        <ul className="space-y-2 text-body-sm" aria-label="Compass legend">
          <li>
            <strong>P · National party</strong> — Economic {party.economic}, Social {party.social}
          </li>
          {[...groups.values()].flatMap((group) =>
            group.caucuses.map((caucus) => (
              <li key={caucus.id}>
                <span
                  className="inline-block h-3 w-3 rounded-full border border-card-border"
                  style={{ backgroundColor: caucus.color }}
                  aria-hidden="true"
                />{" "}
                <strong>
                  {group.number} · {caucus.name}
                </strong>{" "}
                — Economic {group.position.economic}, Social {group.position.social}
              </li>
            ))
          )}
        </ul>
      </div>
    </section>
  );
}
