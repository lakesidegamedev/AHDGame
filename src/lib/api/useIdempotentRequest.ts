"use client";
import { useRef } from "react";

/** The shape a recorded command replies with on refusal. */
export interface IdempotentReply {
  error?: string;
  message?: string;
  code?: string;
  ref?: string;
}

/**
 * POST a recorded command with a uuid `requestId`, cached per request signature.
 * A retry replays the recorded result instead of running twice. The id survives
 * a 5xx or a network failure, and is dropped once the server has answered.
 */
export function useIdempotentRequest() {
  const pending = useRef(new Map<string, string>());

  return async function post<T extends object = IdempotentReply>(
    path: string,
    input: Record<string, unknown>
  ): Promise<{ response: Response; json: T }> {
    const fingerprint = JSON.stringify([path, input]);
    const requestId = pending.current.get(fingerprint) ?? crypto.randomUUID();
    pending.current.set(fingerprint, requestId);
    const response = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...input, requestId }),
    });
    const json = (await response.json().catch(() => ({}))) as T;
    if (response.ok || (response.status < 500 && response.status !== 409))
      pending.current.delete(fingerprint);
    return { response, json };
  };
}
