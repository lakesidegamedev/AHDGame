"use client";
import { useIdempotentRequest } from "@/lib/api/useIdempotentRequest";

/**
 * Retain an action identity until its reply is known, including network failures.
 * The savings screens' name for the shared idempotent POST helper.
 */
export function useSavingsRequest() {
  const post = useIdempotentRequest();
  return (path: string, input: Record<string, unknown>) =>
    post<{ error?: string; holderRouted?: boolean; holderError?: string }>(path, input);
}
