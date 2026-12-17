/** Player op-ed desk limits. Keep submissions readable and reviewable. */

export const OPINION_TITLE_MIN = 8;
export const OPINION_TITLE_MAX = 120;
export const OPINION_BODY_MIN = 400;
export const OPINION_BODY_MAX = 6_000;
export const OPINION_AUTO_HIDE_REPORTS = 3;

export interface OpinionDraft {
  title: string;
  content: string;
}

export type OpinionValidation = { ok: true; draft: OpinionDraft } | { ok: false; error: string };

export function validateOpinionDraft(input: OpinionDraft): OpinionValidation {
  const title = input.title.trim();
  const content = input.content.trim();
  if (title.length < OPINION_TITLE_MIN || title.length > OPINION_TITLE_MAX) {
    return {
      ok: false,
      error: `Title must be ${OPINION_TITLE_MIN}-${OPINION_TITLE_MAX} characters.`,
    };
  }
  if (content.length < OPINION_BODY_MIN || content.length > OPINION_BODY_MAX) {
    return { ok: false, error: `Body must be ${OPINION_BODY_MIN}-${OPINION_BODY_MAX} characters.` };
  }
  return { ok: true, draft: { title, content } };
}

/** Approved pieces are public; pending and rejected pieces stay in the queue. */
export function isOpinionVisible(post: { opinion?: { status?: string } }): boolean {
  return post.opinion?.status === "approved";
}
