type DisplayMode = "focused" | "classic";

interface TurnstileRenderOptions {
  sitekey: string;
  callback: (token: string) => void;
  "expired-callback"?: () => void;
  "error-callback"?: (code?: string) => void;
  theme?: "light" | "dark" | "auto";
}

interface TurnstileGlobal {
  render: (container: HTMLElement, options: TurnstileRenderOptions) => string;
  remove: (widgetId: string) => void;
}

declare global {
  var _mongoClientPromise: Promise<import("mongodb").MongoClient> | undefined;
  var _ahdContestsRunning: boolean | undefined;
  var _ahdContestsOpenCheckedAt: number | undefined;
  var _ahdPostTurnScansRunning: boolean | undefined;
  var __ahdAccountFieldsConsumer: ReturnType<typeof setInterval> | undefined;

  interface Window {
    __AHD_DISPLAY_MODE?: DisplayMode | null;
    turnstile?: TurnstileGlobal;
  }
}

export {};
