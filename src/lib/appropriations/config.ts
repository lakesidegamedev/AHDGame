import { readEnv } from "@/lib/config/read";

export function appropriationsStartTurn(): number | null {
  const raw = readEnv("AHD_APPROPRIATIONS_START_TURN");
  if (!raw || !/^[1-9]\d*$/.test(raw)) return null;
  const turn = Number(raw);
  return Number.isSafeInteger(turn) ? turn : null;
}
