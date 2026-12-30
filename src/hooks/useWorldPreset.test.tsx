// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { WorldFlagsSeedProvider } from "@/contexts/WorldFlagsSeedContext";
import type { WorldFlagsPayload } from "@/lib/world/loadWorldFlags";
import { useWorldPreset } from "@/hooks/useWorldPreset";

function wrapperFor(initialFlags?: WorldFlagsPayload) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <WorldFlagsSeedProvider value={{ initialFlags, enabled: true }}>
        {children}
      </WorldFlagsSeedProvider>
    );
  };
}

describe("useWorldPreset", () => {
  it("reads the preset from the server-seeded world flags", () => {
    const { result } = renderHook(() => useWorldPreset(), {
      wrapper: wrapperFor({ preset: "2027-default" } as WorldFlagsPayload),
    });
    expect(result.current).toBe("2027-default");
  });

  it("falls back to the 2019 default when the world flags are not seeded", () => {
    const { result } = renderHook(() => useWorldPreset(), { wrapper: wrapperFor() });
    expect(result.current).toBe("2019-default");
  });
});
