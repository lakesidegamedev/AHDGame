/**
 * @vitest-environment happy-dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { setAutoTranslateEnabled } from "@/lib/translation/preferences";
import { AutoTranslatedText, clearTranslationSessionCacheForTests } from "./AutoTranslatedText";

function renderWithLocale(ui: React.ReactElement, locale = "en") {
  return render(
    <NextIntlClientProvider locale={locale} messages={{}}>
      {ui}
    </NextIntlClientProvider>
  );
}

describe("AutoTranslatedText", () => {
  beforeEach(() => {
    clearTranslationSessionCacheForTests();
    window.localStorage.clear();
    setAutoTranslateEnabled(true);
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("does not call /api/translate for text already matching target locale", () => {
    renderWithLocale(<AutoTranslatedText text="The senate passed the tax bill today." />);

    expect(screen.getByText("The senate passed the tax bill today.")).toBeTruthy();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("coalesces concurrent requests into a single batched /api/translate call and toggles original", async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(
        JSON.stringify({
          results: [
            {
              originalText: "Wir brauchen eine neue Steuerreform",
              translatedText: "We need a new tax reform",
              detectedLanguage: "de",
              detectedLanguageName: "German",
              alreadyInTarget: false,
              translated: true,
            },
            {
              originalText: "Necesitamos aprobar esta ley hoy",
              translatedText: "We need to pass this law today",
              detectedLanguage: "es",
              detectedLanguageName: "Spanish",
              alreadyInTarget: false,
              translated: true,
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    renderWithLocale(
      <div>
        <AutoTranslatedText
          text="Wir brauchen eine neue Steuerreform"
          render={(displayText) => <span>{displayText}</span>}
        />
        <AutoTranslatedText
          text="Necesitamos aprobar esta ley hoy"
          render={(displayText) => <span>{displayText}</span>}
        />
      </div>
    );

    await waitFor(() => {
      expect(screen.getByText("We need a new tax reform")).toBeTruthy();
      expect(screen.getByText("We need to pass this law today")).toBeTruthy();
    });

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Translated from German")).toBeTruthy();
    expect(screen.getByText("Translated from Spanish")).toBeTruthy();

    const toggles = screen.getAllByRole("button", { name: "Show original" });
    fireEvent.click(toggles[0]);
    expect(screen.getByText("Wir brauchen eine neue Steuerreform")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Show translation" }));
    expect(screen.getByText("We need a new tax reform")).toBeTruthy();
  });

  it("skips translation when disabled in localStorage", () => {
    setAutoTranslateEnabled(false);

    renderWithLocale(<AutoTranslatedText text="Wir brauchen eine neue Steuerreform" />);

    expect(screen.getByText("Wir brauchen eine neue Steuerreform")).toBeTruthy();
    expect(fetch).not.toHaveBeenCalled();
  });
});
