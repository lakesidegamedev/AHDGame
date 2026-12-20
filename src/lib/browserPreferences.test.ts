import { describe, expect, it } from "vitest";
import {
  DEFAULT_BROWSER_PREFERENCES,
  parseBrowserPreferences,
  resolveLowRamMode,
} from "./browserPreferences";

describe("parseBrowserPreferences", () => {
  it("uses smart defaults for untouched or malformed storage", () => {
    expect(parseBrowserPreferences(null)).toEqual(DEFAULT_BROWSER_PREFERENCES);
    expect(parseBrowserPreferences("{not json")).toEqual(DEFAULT_BROWSER_PREFERENCES);
  });

  it("preserves valid imported values and clamps volume", () => {
    expect(
      parseBrowserPreferences({
        reducedMotion: true,
        highContrast: true,
        language: "fr",
        gameSounds: false,
        masterVolume: 140.4,
        eventSounds: false,
        audioCustomized: true,
      })
    ).toEqual({
      reducedMotion: true,
      highContrast: true,
      lowRamMode: "auto",
      language: "en",
      gameSounds: false,
      masterVolume: 100,
      eventSounds: false,
      audioCustomized: true,
    });
  });

  it("fills missing fields without discarding valid values", () => {
    expect(parseBrowserPreferences(JSON.stringify({ masterVolume: 24 }))).toEqual({
      ...DEFAULT_BROWSER_PREFERENCES,
      masterVolume: 24,
    });
  });

  it("parses explicit lowRamMode values and ignores invalid values", () => {
    expect(parseBrowserPreferences({ lowRamMode: "on" }).lowRamMode).toBe("on");
    expect(parseBrowserPreferences({ lowRamMode: "off" }).lowRamMode).toBe("off");
    expect(parseBrowserPreferences({ lowRamMode: "extreme" }).lowRamMode).toBe("auto");
  });
});

describe("resolveLowRamMode", () => {
  it("respects explicit on and off overrides", () => {
    expect(resolveLowRamMode("on", { deviceMemory: 16 })).toBe(true);
    expect(resolveLowRamMode("off", { deviceMemory: 1, saveData: true })).toBe(false);
  });

  it("auto-enables on low deviceMemory, saveData, or low-core Android store WebView", () => {
    expect(resolveLowRamMode("auto", { deviceMemory: 2 })).toBe(true);
    expect(resolveLowRamMode("auto", { deviceMemory: 8, saveData: true })).toBe(true);
    expect(
      resolveLowRamMode("auto", {
        deviceMemory: 4,
        hardwareConcurrency: 2,
        userAgent: "Mozilla/5.0 (Linux; Android 13) AHDClient/1.0",
        storeApp: true,
      })
    ).toBe(true);
    expect(resolveLowRamMode("auto", { deviceMemory: 8, hardwareConcurrency: 8 })).toBe(false);
  });
});
