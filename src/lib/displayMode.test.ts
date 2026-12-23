import { describe, expect, it } from "vitest";
import {
  hasNativeStatusDockUserAgent,
  hasNativeTopBarUserAgent,
  isClientShellUserAgent,
  isInAppWebViewUserAgent,
  isNativeAppUserAgent,
  isIosStoreAppUserAgent,
  isStoreAppUserAgent,
} from "./displayMode";

const CAPACITOR =
  "Mozilla/5.0 (Linux; Android 14; wv) AppleWebKit/537.36 Chrome/124.0.0.0 Mobile Safari/537.36 AHD-Android/0.4.0";
const SHELL_ANDROID =
  "Mozilla/5.0 (Linux; Android 14; wv) AppleWebKit/537.36 Chrome/124.0.0.0 Mobile Safari/537.36 AHDClient-Mobile/2.1.0";
const SHELL_IOS =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 AHDClient-Mobile/2.1.0";
const SHELL_DESKTOP = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AHDClient-Desktop/2.3.4";
const BROWSER =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0.0.0 Safari/537.36";

describe("in-app webview user agents", () => {
  it("keeps the Capacitor marker as the only chrome-suppressing agent", () => {
    expect(isNativeAppUserAgent(CAPACITOR)).toBe(true);
    expect(isNativeAppUserAgent(SHELL_ANDROID)).toBe(false);
    expect(isNativeAppUserAgent(SHELL_IOS)).toBe(false);
  });

  it("recognises the AHDClient mobile shell on both platforms", () => {
    expect(isClientShellUserAgent(SHELL_ANDROID)).toBe(true);
    expect(isClientShellUserAgent(SHELL_IOS)).toBe(true);
    expect(isClientShellUserAgent(CAPACITOR)).toBe(false);
    expect(isClientShellUserAgent(BROWSER)).toBe(false);
  });

  it("recognises the desktop client shell without treating a browser as one", () => {
    expect(isClientShellUserAgent(SHELL_DESKTOP)).toBe(true);
    expect(isInAppWebViewUserAgent(SHELL_DESKTOP)).toBe(true);
    expect(isClientShellUserAgent(BROWSER)).toBe(false);
  });

  it("treats either marker as an in-app webview and browsers as neither", () => {
    expect(isInAppWebViewUserAgent(CAPACITOR)).toBe(true);
    expect(isInAppWebViewUserAgent(SHELL_IOS)).toBe(true);
    expect(isInAppWebViewUserAgent(BROWSER)).toBe(false);
    expect(isInAppWebViewUserAgent("")).toBe(false);
  });

  it("marks only the phone app as a store build that hides purchase links", () => {
    expect(isStoreAppUserAgent(SHELL_IOS)).toBe(true);
    expect(isStoreAppUserAgent(SHELL_ANDROID)).toBe(true);
    expect(isStoreAppUserAgent(SHELL_DESKTOP)).toBe(false);
    expect(isStoreAppUserAgent(CAPACITOR)).toBe(false);
    expect(isStoreAppUserAgent(BROWSER)).toBe(false);
  });
});

describe("isIosStoreAppUserAgent", () => {
  it("matches only the iOS store app, not the Android one", () => {
    expect(isIosStoreAppUserAgent(SHELL_IOS)).toBe(true);
    expect(isIosStoreAppUserAgent(SHELL_ANDROID)).toBe(false);
    expect(isIosStoreAppUserAgent(SHELL_DESKTOP)).toBe(false);
    expect(isIosStoreAppUserAgent(CAPACITOR)).toBe(false);
    expect(isIosStoreAppUserAgent(BROWSER)).toBe(false);
  });
});

describe("hasNativeStatusDockUserAgent", () => {
  const phone = "Mozilla/5.0 (iPhone) AppleWebKit Mobile AHDClient-Mobile/2.10.0";
  it("is true only for a phone build that announces its status dock", () => {
    expect(hasNativeStatusDockUserAgent(`${phone} AHDClientNativeStatus/1`)).toBe(true);
    expect(hasNativeStatusDockUserAgent(phone)).toBe(false);
  });
  it("never applies to desktop or plain browsers, even with the marker", () => {
    expect(
      hasNativeStatusDockUserAgent("Mozilla/5.0 AHDClient-Desktop/2.10.0 AHDClientNativeStatus/1")
    ).toBe(false);
    expect(hasNativeStatusDockUserAgent("Mozilla/5.0 AHDClientNativeStatus/1")).toBe(false);
  });
});

describe("hasNativeTopBarUserAgent", () => {
  const ios213 =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148 AHDClient-Mobile/2.13.0 AHDClientNativeStatus/1";
  const android2131 =
    "Mozilla/5.0 (Linux; Android 16; wv) Mobile Safari/537.36 AHDClient-Mobile/2.13.1 AHDClientNativeStatus/1";
  it("matches iOS 2.13.0+ and Android 2.13.1+ with the native dock marker", () => {
    expect(hasNativeTopBarUserAgent(ios213)).toBe(true);
    expect(hasNativeTopBarUserAgent(ios213.replace("2.13.0", "2.14.1"))).toBe(true);
    expect(hasNativeTopBarUserAgent(android2131)).toBe(true);
    expect(hasNativeTopBarUserAgent(android2131.replace("2.13.1", "2.13.2"))).toBe(true);
  });
  it("keeps the site top bar for older app versions", () => {
    expect(hasNativeTopBarUserAgent(ios213.replace("2.13.0", "2.12.3"))).toBe(false);
    expect(hasNativeTopBarUserAgent(ios213.replace("2.13.0", "2.13.1"))).toBe(true);
    expect(hasNativeTopBarUserAgent(ios213.replace(" AHDClientNativeStatus/1", ""))).toBe(false);
    expect(hasNativeTopBarUserAgent(android2131.replace("2.13.1", "2.13.0"))).toBe(false);
    expect(hasNativeTopBarUserAgent(android2131.replace(" AHDClientNativeStatus/1", ""))).toBe(
      false
    );
  });
  it("never matches desktop or browsers", () => {
    expect(
      hasNativeTopBarUserAgent("Mozilla/5.0 AHDClient-Desktop/2.13.1 AHDClientNativeStatus/1")
    ).toBe(false);
    expect(hasNativeTopBarUserAgent(BROWSER)).toBe(false);
  });
});
