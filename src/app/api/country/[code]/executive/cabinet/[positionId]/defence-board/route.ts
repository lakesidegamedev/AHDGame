import { POST as handlePOST } from "@/lib/api/commands/country/[code]/executive/cabinet/[positionId]/defence-board/handlers";

export function POST(...args: Parameters<typeof handlePOST>) {
  return handlePOST(...args);
}
