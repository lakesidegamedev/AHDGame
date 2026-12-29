import { useId } from "react";
import type { QuestionSymbol } from "@/lib/nationalQuestion/rules/chapters";
import { MEDAL_SYMBOLS } from "./medalSymbols";

export type MedalTone = "left" | "right" | "helps" | "hurts";

const FACE: Record<MedalTone, { edge: string; center: string; rim: string }> = {
  left: { edge: "#0f2136", center: "#2d6aa8", rim: "#7fb4e6" },
  right: { edge: "#2e2109", center: "#96701f", rim: "#e6c565" },
  helps: { edge: "#0f2b20", center: "#2b7a55", rim: "#7fd0a5" },
  hurts: { edge: "#331114", center: "#8d3238", rim: "#e08a8a" },
};

const LEAF = "M0 6Q-9 -8 0 -31Q9 -8 0 6Z";

/** Two rows of leaves climbing each side from the foot of the medal. */
const LEAVES = [-1, 1].flatMap((side) =>
  Array.from({ length: 8 }, (_, step) => {
    const degrees = 8 + step * 17;
    const angle = (degrees * Math.PI) / 180;
    return [
      { radius: 80, tilt: -34, size: 1.05 - step * 0.03 },
      { radius: 84, tilt: 4, size: 1 - step * 0.03 },
    ].map(({ radius, tilt, size }) => {
      const x = (100 + side * radius * Math.sin(angle)).toFixed(1);
      const y = (100 + radius * Math.cos(angle)).toFixed(1);
      return `translate(${x} ${y}) rotate(${side * (90 - degrees - tilt)}) scale(${size.toFixed(2)})`;
    });
  }).flat()
);

/** A metal medal in a laurel wreath. Decorative: its meaning is always written beside it. */
export function Medal({
  symbol,
  tone,
  dimmed = false,
  className = "",
}: {
  symbol: QuestionSymbol;
  tone: MedalTone;
  dimmed?: boolean;
  className?: string;
}) {
  const id = useId();
  const face = FACE[tone];
  return (
    <svg
      viewBox="0 0 200 200"
      aria-hidden="true"
      className={`block overflow-visible drop-shadow-lg transition-[filter] duration-700 ${
        dimmed ? "brightness-75 saturate-50" : ""
      } ${className}`}
    >
      <defs>
        <linearGradient id={`${id}metal`} x1="0" y1="0" x2="0.7" y2="1">
          <stop stopColor="#f4ecd2" />
          <stop offset="0.3" stopColor="#b79a57" />
          <stop offset="0.55" stopColor="#6a5326" />
          <stop offset="0.8" stopColor="#cbb06a" />
          <stop offset="1" stopColor="#4b3916" />
        </linearGradient>
        <radialGradient id={`${id}face`} cx="0.4" cy="0.28" r="0.85">
          <stop stopColor={face.center} />
          <stop offset="1" stopColor={face.edge} />
        </radialGradient>
        <linearGradient id={`${id}relief`} x1="0" y1="0" x2="0" y2="1">
          <stop stopColor="#fffdf4" />
          <stop offset="0.5" stopColor="#e2d9bd" />
          <stop offset="1" stopColor="#9d9271" />
        </linearGradient>
      </defs>
      <g fill={`url(#${id}metal)`} stroke="#231a08" strokeWidth="1.2">
        {LEAVES.map((transform) => (
          <path key={transform} d={LEAF} transform={transform} />
        ))}
      </g>
      <circle cx="100" cy="100" r="76" fill="#14100a" />
      <circle cx="100" cy="100" r="73" fill={`url(#${id}metal)`} />
      <circle cx="100" cy="100" r="63" fill="#14100a" />
      <circle cx="100" cy="100" r="60.5" fill={`url(#${id}face)`} />
      <circle
        cx="100"
        cy="100"
        r="56"
        fill="none"
        stroke={face.rim}
        strokeOpacity="0.35"
        strokeWidth="1.5"
      />
      <g transform="translate(12 12) scale(0.88)" fillRule="evenodd">
        <path d={MEDAL_SYMBOLS[symbol]} transform="translate(0 4)" fill="#000" opacity="0.5" />
        <path d={MEDAL_SYMBOLS[symbol]} fill={`url(#${id}relief)`} />
      </g>
      <path d="M46 82A57 57 0 0 1 154 82Q100 62 46 82Z" fill="#fff" opacity="0.09" />
    </svg>
  );
}
