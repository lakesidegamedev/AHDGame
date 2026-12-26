export interface TranslationItemInput {
  text: string;
}

export interface TranslationResult {
  originalText: string;
  translatedText: string;
  detectedLanguage: string;
  detectedLanguageName: string;
  alreadyInTarget: boolean;
  translated: boolean;
}

export interface ValidatedTranslationPayload {
  detectedLanguage: string;
  detectedLanguageName: string;
  translatedText: string;
  alreadyInTarget: boolean;
}

export interface TextTranslationDoc {
  _id: string;
  targetLocale: string;
  detectedLanguage: string;
  detectedLanguageName: string;
  translatedText: string;
  alreadyInTarget: boolean;
  model: string;
  createdAt: Date;
  expiresAt: Date;
}
