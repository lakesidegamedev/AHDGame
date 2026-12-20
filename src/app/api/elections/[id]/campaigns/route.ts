import {
  GET as handleGET,
  POST as handlePOST,
} from "@/lib/api/commands/elections/[id]/campaigns/handlers";

export function GET(...args: Parameters<typeof handleGET>) {
  return handleGET(...args);
}

export function POST(...args: Parameters<typeof handlePOST>) {
  return handlePOST(...args);
}
