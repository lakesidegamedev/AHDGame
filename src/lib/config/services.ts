/** Credentials and endpoints for services outside the game server. */

function r2PublicUrl(): string | undefined {
  return process.env.CLOUDFLARE_R2_PUBLIC_URL;
}

export const servicesConfig = {
  keirControlToken: () => process.env.KEIR_GAME_CONTROL_TOKEN,
  andyUnbanToken: () => process.env.ANDY_GAME_UNBAN_TOKEN,
  gitToken: () => process.env.GIT_TOKEN,
  githubRepo: () => process.env.GITHUB_REPO,

  sentryApiUrl: () => process.env.SENTRY_API_URL,
  sentryOrg: () => process.env.SENTRY_ORG,
  sentryApiToken: () => process.env.SENTRY_API_TOKEN,
  sentryEnvironment: () => process.env.SENTRY_ENVIRONMENT,

  r2AccountId: () => process.env.CLOUDFLARE_R2_ACCOUNT_ID,
  r2AccessKeyId: () => process.env.CLOUDFLARE_R2_ACCESS_KEY_ID,
  r2SecretAccessKey: () => process.env.CLOUDFLARE_R2_SECRET_ACCESS_KEY,
  r2BucketName: () => process.env.CLOUDFLARE_R2_BUCKET_NAME,
  r2PublicUrl,
  r2PublicBaseUrl: () => r2PublicUrl()?.replace(/\/$/, ""),

  patreonCreatorToken: () => process.env.PATREON_CREATOR_TOKEN,
  patreonCampaignId: () => process.env.PATREON_CAMPAIGN_ID,
  appleIapAllowSandbox: () => process.env.APPLE_IAP_ALLOW_SANDBOX === "1",

  resendApiKey: () => process.env.RESEND_API_KEY,
  emailFrom: () => process.env.EMAIL_FROM,
  smtpHost: () => process.env.SMTP_HOST?.trim() || undefined,
  smtpPort: () => {
    const port = Number(process.env.SMTP_PORT);
    return Number.isInteger(port) && port > 0 && port < 65536 ? port : 25;
  },

  fcmProjectId: () => process.env.FCM_PROJECT_ID,
  fcmClientEmail: () => process.env.FCM_CLIENT_EMAIL,
  fcmPrivateKey: () => process.env.FCM_PRIVATE_KEY,
  apnsTeamId: () => process.env.APNS_TEAM_ID,
  apnsKeyId: () => process.env.APNS_KEY_ID,
  apnsPrivateKey: () => process.env.APNS_PRIVATE_KEY,

  discordAlertWebhookUrl: () => process.env.DISCORD_ALERT_WEBHOOK_URL,
  wikiReportEndpoint: () => process.env.WIKI_REPORT_ENDPOINT,
  askDrawerUrl: () => process.env.ASK_DRAWER_URL,
  askDrawerSecret: () => process.env.ASK_DRAWER_SECRET,
  platformEventUrl: () => process.env.PLATFORM_EVENT_URL,
  platformEventToken: () => process.env.PLATFORM_EVENT_TOKEN,

  discordBotApiKey: () => process.env.DISCORD_BOT_API_KEY,
  publicBotApiKey: () => process.env.PUBLIC_BOT_API_KEY,
  internalApiKey: () => process.env.INTERNAL_API_KEY,
  askS2sToken: () => process.env.ASK_S2S_TOKEN,
  lakesideS2sToken: () => process.env.LAKESIDE_S2S_TOKEN,
  cronSecret: () => process.env.CRON_SECRET,
  seedSecret: () => process.env.SEED_SECRET,
  cfOriginSecret: () => process.env.CF_ORIGIN_SECRET,

  ollamaApiKey: () => process.env.OLLAMA_API_KEY?.trim() || undefined,
  ollamaBaseUrl: () => process.env.OLLAMA_BASE_URL?.trim() || "https://ollama.com/v1",
  ollamaSummaryModel: () => process.env.OLLAMA_SUMMARY_MODEL?.trim() || "deepseek-v4.1-flash:1214",

  antagonistInternalToken: () => process.env.ANTAGONIST_INTERNAL_TOKEN?.trim() || undefined,
  antagonistModel: () => process.env.ANTAGONIST_MODEL?.trim() || "muse-spark-open",
  antagonistFallbackModels: (): string[] => {
    const defaults = ["mistral-large-4", "gemma4:31b"];
    const raw = process.env.ANTAGONIST_FALLBACK_MODELS?.trim();
    if (!raw) return defaults;
    const list = raw
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);
    return list.length > 0 ? list : defaults;
  },
  antagonistAllowCnModels: () =>
    process.env.ANTAGONIST_ALLOW_CN_MODELS?.trim().toLowerCase() === "true",
  /** @deprecated Use antagonistAllowCnModels. */
  antagonistAllowCnDeepseek: () =>
    process.env.ANTAGONIST_ALLOW_CN_DEEPSEEK?.trim().toLowerCase() === "true",

  translationApiKey: () =>
    process.env.TRANSLATION_API_KEY?.trim() ||
    process.env.DEEPSEEK_API_KEY?.trim() ||
    process.env.OLLAMA_API_KEY?.trim() ||
    undefined,
  translationBaseUrl: () =>
    process.env.TRANSLATION_BASE_URL?.trim() ||
    (process.env.DEEPSEEK_API_KEY?.trim()
      ? "https://api.deepseek.com/v1"
      : process.env.OLLAMA_BASE_URL?.trim() || "https://ollama.com/v1"),
  translationModel: () =>
    process.env.TRANSLATION_MODEL?.trim() ||
    (process.env.DEEPSEEK_API_KEY?.trim()
      ? "deepseek-chat"
      : process.env.OLLAMA_SUMMARY_MODEL?.trim() || "deepseek-v4.1-flash:1214"),
} as const;
