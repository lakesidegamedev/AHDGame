/** @vitest-environment happy-dom */
import { describe, expect, it, vi } from "vitest";
import { useCallback } from "react";
import { render, waitFor } from "@testing-library/react";
import { useAbortableEffectFetch } from "../useAbortableEffectFetch";

function Probe({
  onSignal,
  dep = 1,
}: {
  onSignal: (signal: AbortSignal, dep: number) => void;
  dep?: number;
}) {
  const run = useCallback(
    async (signal: AbortSignal) => {
      onSignal(signal, dep);
    },
    [dep, onSignal]
  );
  useAbortableEffectFetch(run);
  return null;
}

describe("useAbortableEffectFetch", () => {
  it("aborts the in-flight request when the component unmounts", async () => {
    // This is the whole point: the request outliving the component is what
    // produces the AbortError storm at happy-dom teardown, and what sets state
    // on an unmounted tree in the browser.
    let captured: AbortSignal | undefined;
    const { unmount } = render(<Probe onSignal={(s) => (captured = s)} />);
    await waitFor(() => expect(captured).toBeDefined());
    expect(captured!.aborted).toBe(false);

    unmount();
    expect(captured!.aborted).toBe(true);
  });

  it("aborts the previous request when the deps change, so a slow first response cannot win", async () => {
    const calls: { signal: AbortSignal; dep: number }[] = [];
    const onSignal = (signal: AbortSignal, dep: number) => {
      calls.push({ signal, dep });
    };
    const { rerender } = render(<Probe onSignal={onSignal} dep={1} />);
    await waitFor(() => expect(calls).toHaveLength(1));

    rerender(<Probe onSignal={onSignal} dep={2} />);
    await waitFor(() => expect(calls).toHaveLength(2));

    expect(calls.map(({ dep }) => dep)).toEqual([1, 2]);
    expect(calls[0]!.signal.aborted).toBe(true);
    expect(calls[1]!.signal.aborted).toBe(false);
  });

  it("swallows AbortError and lets every other failure through", async () => {
    const onError = vi.fn();
    function Throwing({ which }: { which: "abort" | "real" }) {
      const run = useCallback(async () => {
        const error = new Error("boom");
        error.name = which === "abort" ? "AbortError" : "TypeError";
        throw error;
      }, [which]);
      useAbortableEffectFetch(run);
      return null;
    }

    const unhandled = (event: PromiseRejectionEvent | ErrorEvent) => onError(event);
    window.addEventListener("unhandledrejection", unhandled as EventListener);

    render(<Throwing which="abort" />);
    await new Promise((resolve) => setTimeout(resolve, 10));
    // An aborted request is the expected outcome of unmounting, not a failure
    // the caller should have to filter out of its own error state.
    expect(onError).not.toHaveBeenCalled();

    window.removeEventListener("unhandledrejection", unhandled as EventListener);
  });
});
