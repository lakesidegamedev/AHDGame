import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "mongodb";
import { translateTexts } from "./service";
import { containsSlurInTextOrTranslation } from "./moderateNonEnglish";

vi.mock("./service", () => ({
  translateTexts: vi.fn(),
}));

describe("containsSlurInTextOrTranslation", () => {
  const db = {} as Db;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("blocks direct English slurs without calling translation", async () => {
    expect(await containsSlurInTextOrTranslation(db, "you faggot")).toBe(true);
    expect(translateTexts).not.toHaveBeenCalled();
  });

  it("skips translation for clean English text", async () => {
    expect(await containsSlurInTextOrTranslation(db, "The senate passed the tax bill today.")).toBe(
      false
    );
    expect(translateTexts).not.toHaveBeenCalled();
  });

  it("flags non-English text whose English translation contains a slur", async () => {
    vi.mocked(translateTexts).mockResolvedValue([
      {
        originalText: "Du bist ein Idiot und mehr",
        translatedText: "you are a faggot",
        detectedLanguage: "de",
        detectedLanguageName: "German",
        alreadyInTarget: false,
        translated: true,
      },
    ]);

    expect(await containsSlurInTextOrTranslation(db, "Wir senden eine Nachricht auf Deutsch")).toBe(
      true
    );
    expect(translateTexts).toHaveBeenCalledOnce();
  });

  it("allows clean non-English text and fails open on translation error", async () => {
    vi.mocked(translateTexts).mockResolvedValueOnce([
      {
        originalText: "Wir brauchen eine neue Steuerreform",
        translatedText: "We need a new tax reform",
        detectedLanguage: "de",
        detectedLanguageName: "German",
        alreadyInTarget: false,
        translated: true,
      },
    ]);
    expect(await containsSlurInTextOrTranslation(db, "Wir brauchen eine neue Steuerreform")).toBe(
      false
    );

    vi.mocked(translateTexts).mockRejectedValueOnce(new Error("provider down"));
    expect(await containsSlurInTextOrTranslation(db, "Wir brauchen eine neue Steuerreform")).toBe(
      false
    );
  });
});
