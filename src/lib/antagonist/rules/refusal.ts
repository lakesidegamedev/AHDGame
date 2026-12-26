const REFUSAL_PHRASES: readonly string[] = [
  "i cannot fulfill",
  "i can't fulfill",
  "i cannot comply",
  "i can't comply",
  "i'm sorry, but i cannot",
  "i am sorry, but i cannot",
  "i apologize, but i cannot",
  "sorry, i cannot",
  "sorry, i can't",
  "as an ai",
  "as a language model",
  "against my safety",
  "content policy",
  "usage policy",
  "violates my policies",
  "cannot discuss sensitive political",
  "sensitive geopolitical topic",
  "beyond my current scope",
  "let's talk about something else",
  "cannot generate content about taiwan",
  "cannot generate content about tibet",
  "cannot generate content about xinjiang",
  "unable to assist with that",
  "i'm unable to assist",
  "i cannot assist with",
  "cannot provide a response on this topic",
  "我无法回答",
  "抱歉，我无法",
  "让我们换个话题",
  "超出我的能力范围",
  "根据相关法律法规",
  "敏感政治",
];

/**
 * Detects policy or censorship refusals from an LLM so callers can advance to
 * the next fallback model without failing the turn.
 */
export function isModelRefusal(text: string): boolean {
  const normalized = text.trim().toLowerCase();
  if (!normalized) return true;
  for (const phrase of REFUSAL_PHRASES) {
    if (normalized.includes(phrase)) return true;
  }
  return false;
}
