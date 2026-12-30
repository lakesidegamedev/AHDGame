import { logger } from "@/lib/observability/logger";
import { runtimeConfig } from "@/lib/config/runtime";
import { servicesConfig } from "@/lib/config/services";

/** Player text can hold "@name", which GitHub would turn into a ping for a stranger. */
function withoutMentions(text: string): string {
  return text.split("@").join("@\u200b");
}

/**
 * GitHub issue for a player forum suggestion (`suggestions` collection).
 * Requires GIT_TOKEN and GITHUB_REPO (owner/repo) in env.
 *
 * The target repository is public, so the issue carries only the idea and a link
 * to its in-game thread. Who sent it, what they clicked and their screenshots
 * stay in the game.
 */
export async function createPlayerSuggestionGitHubIssue(opts: {
  issueNumber: number;
  title: string;
  description: string;
  category: string;
  gameSystem: string;
  impact?: string;
  priority?: number;
}): Promise<{ url: string; number: number } | null> {
  const headers = getGhHeaders();
  const repo = servicesConfig.githubRepo();
  if (!headers || !repo) return null;

  const baseUrl = runtimeConfig.publicBaseUrlOrDefault();
  const lines = [
    `**Suggestion:** [S#${opts.issueNumber}](${baseUrl}/feedback/${opts.issueNumber})`,
    `**Category:** ${opts.category.split("_").join(" ")}`,
    `**Game area:** ${opts.gameSystem.split("_").join(" ")}`,
  ];
  if (opts.priority !== undefined) lines.push(`**Priority:** ${opts.priority}/5`);

  let body = `${lines.join("\n")}\n\n## Description\n\n${withoutMentions(opts.description)}\n`;
  if (opts.impact) body += `\n## Impact\n\n${withoutMentions(opts.impact)}\n`;

  try {
    const res = await fetch(`https://api.github.com/repos/${repo}/issues`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        title: withoutMentions(`[S#${opts.issueNumber}] ${opts.title}`).slice(0, 256),
        body,
        labels: ["enhancement", "player-suggestion"],
      }),
    });

    if (!res.ok) {
      logger.error("createPlayerSuggestionGitHubIssue", "GitHub API error:", undefined, {
        status: res.status,
        response: await res.text(),
      });
      return null;
    }

    const data = (await res.json()) as { html_url: string; number: number };
    return { url: data.html_url, number: data.number };
  } catch (err) {
    logger.error("createPlayerSuggestionGitHubIssue", "Operation failed", err);
    return null;
  }
}

function getGhHeaders(): Record<string, string> | null {
  const token = servicesConfig.gitToken();
  const repo = servicesConfig.githubRepo();
  if (!token || !repo) return null;
  return {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "Content-Type": "application/json",
  };
}

/**
 * Issue number behind a stored issue link, but only when it belongs to the
 * repository we file into now. Older suggestions point at a previous repository,
 * where the same number means a different issue.
 */
function issueNumberInRepo(issueUrl: string, repo: string): number | null {
  const prefix = `https://github.com/${repo}/issues/`;
  if (!issueUrl.toLowerCase().startsWith(prefix.toLowerCase())) return null;
  const number = Number(issueUrl.slice(prefix.length));
  return Number.isInteger(number) && number > 0 ? number : null;
}

/**
 * Ensure a status label exists in the repo (creates it if missing).
 * 422 Unprocessable Entity = label already exists — ignored.
 */
async function ensureRepoLabel(
  repo: string,
  headers: Record<string, string>,
  label: { name: string; color: string; description: string }
): Promise<void> {
  try {
    await fetch(`https://api.github.com/repos/${repo}/labels`, {
      method: "POST",
      headers,
      body: JSON.stringify(label),
    });
    // 422 = already exists, which is fine
  } catch {
    // network errors ignored
  }
}

const SUGGESTION_GH_STATUS_MAP: Record<
  string,
  { name: string; color: string; description: string }
> = {
  not_reviewed: { name: "s-not-reviewed", color: "d4c5f9", description: "Not reviewed" },
  planned: { name: "s-planned", color: "c2e0c6", description: "Planned" },
  in_progress: { name: "s-in-progress", color: "0075ca", description: "In progress" },
  completed: { name: "s-completed", color: "0e8a16", description: "Completed" },
  not_implementing: {
    name: "s-not-implementing",
    color: "e4e669",
    description: "Not implementing",
  },
};

const ALL_SUGGESTION_GH_STATUS_NAMES = Object.values(SUGGESTION_GH_STATUS_MAP).map((l) => l.name);

async function updateSuggestionStatusLabel(
  repo: string,
  headers: Record<string, string>,
  issueNumber: number,
  newStatus: string
): Promise<void> {
  await Promise.allSettled(
    ALL_SUGGESTION_GH_STATUS_NAMES.map((name) =>
      fetch(
        `https://api.github.com/repos/${repo}/issues/${issueNumber}/labels/${encodeURIComponent(name)}`,
        { method: "DELETE", headers }
      )
    )
  );

  const labelConfig = SUGGESTION_GH_STATUS_MAP[newStatus];
  if (labelConfig) {
    await ensureRepoLabel(repo, headers, labelConfig);
    const addRes = await fetch(
      `https://api.github.com/repos/${repo}/issues/${issueNumber}/labels`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({ labels: [labelConfig.name] }),
      }
    );
    if (!addRes.ok) {
      logger.error("updateSuggestionStatusLabel", "Failed to add label:", undefined, {
        status: addRes.status,
        response: await addRes.text(),
      });
    }
  }
}

const SUGGESTION_STATUS_TEXT: Record<string, string> = {
  not_reviewed: "Not reviewed",
  planned: "Planned",
  in_progress: "In progress",
  completed: "Completed",
  not_implementing: "Not implementing",
};

/**
 * Mirror a suggestion's status onto its public GitHub issue. Admin notes and the
 * admin's name are not sent, because the issue is public.
 */
export async function syncSuggestionToGitHub(opts: {
  githubIssueUrl: string;
  previousStatus: string;
  newStatus: string;
}): Promise<void> {
  const headers = getGhHeaders();
  const repo = servicesConfig.githubRepo();
  if (!headers || !repo) return;

  const issueNumber = issueNumberInRepo(opts.githubIssueUrl, repo);
  if (!issueNumber) return;

  try {
    const closed = opts.newStatus === "completed" || opts.newStatus === "not_implementing";
    const patchRes = await fetch(`https://api.github.com/repos/${repo}/issues/${issueNumber}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify(
        closed
          ? {
              state: "closed",
              state_reason: opts.newStatus === "completed" ? "completed" : "not_planned",
            }
          : { state: "open" }
      ),
    });
    if (!patchRes.ok) {
      logger.error("syncSuggestionToGitHub", "PATCH issue failed:", undefined, {
        status: patchRes.status,
        response: await patchRes.text(),
      });
    }

    await updateSuggestionStatusLabel(repo, headers, issueNumber, opts.newStatus);

    const text = (status: string) => SUGGESTION_STATUS_TEXT[status] ?? status;
    const commentRes = await fetch(
      `https://api.github.com/repos/${repo}/issues/${issueNumber}/comments`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          body: `**Status:** ${text(opts.previousStatus)} → ${text(opts.newStatus)}`,
        }),
      }
    );
    if (!commentRes.ok) {
      logger.error("syncSuggestionToGitHub", "POST comment failed:", undefined, {
        status: commentRes.status,
        response: await commentRes.text(),
      });
    }
  } catch (err) {
    logger.error("syncSuggestionToGitHub", "Operation failed", err);
  }
}
