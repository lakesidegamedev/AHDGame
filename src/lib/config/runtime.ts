/** Deployment identity and feature switches set per environment. */

export const DEFAULT_PUBLIC_BASE_URL = "https://ahousedividedgame.com";

function publicBaseUrl(): string | undefined {
  return process.env.NEXT_PUBLIC_BASE_URL;
}

export const runtimeConfig = {
  publicBaseUrl,
  publicBaseUrlOrDefault: () => publicBaseUrl() || DEFAULT_PUBLIC_BASE_URL,
  nodeEnv: () => process.env.NODE_ENV,
  vercelEnv: () => process.env.VERCEL_ENV,
  singleplayer: () => process.env.SINGLEPLAYER === "1",
  singleplayerManagedMongo: () => process.env.SINGLEPLAYER_MANAGED_MONGO === "1",
  allowedOrigins: () => process.env.ALLOWED_ORIGINS,
  logRequests: () => process.env.LOG_REQUESTS === "1",
  publicViewingMode: () => process.env.PUBLIC_VIEWING_MODE,
  gameIteration: () => process.env.GAME_ITERATION,
  gameStartDate: () => process.env.GAME_START_DATE,
  annualAppropriationsEnforcement: () => process.env.AHD_ENFORCE_ANNUAL_APPROPRIATIONS === "true",

  retentionEnabled: () => process.env.RETENTION_ENABLED === "1",
  nativePushEnabled: () => process.env.NATIVE_PUSH_ENABLED === "true",
  auditMirrorSystemMoney: () => process.env.AUDIT_MIRROR_SYSTEM_MONEY === "1",
  blackjackHouseEdge: () => process.env.BLACKJACK_HOUSE_EDGE,

  ukConferencePayoff: () => process.env.UK_CONFERENCE_PAYOFF,
  ukConfidenceGaugeDissolution: () => process.env.UK_CONFIDENCE_GAUGE_DISSOLUTION === "1",
  ukManifestoVoteEffect: () => process.env.UK_MANIFESTO_VOTE_EFFECT === "1",

  bondHistoryEveryTurns: () => process.env.AHD_BOND_HISTORY_EVERY_TURNS,
  demographicEveryTurns: () => process.env.AHD_DEMOGRAPHIC_EVERY_TURNS,
  demographicFlowsEveryTurns: () => process.env.AHD_DEMOGRAPHIC_FLOWS_EVERY_TURNS,
  demographicEffectsEveryTurns: () => process.env.AHD_DEMOGRAPHIC_EFFECTS_EVERY_TURNS,
  independenceDesireEveryTurns: () => process.env.AHD_INDEPENDENCE_DESIRE_EVERY_TURNS,
  politicalMetricsEveryTurns: () => process.env.AHD_POLITICAL_METRICS_EVERY_TURNS,
  sociEveryTurns: () => process.env.AHD_SOCI_EVERY_TURNS,
} as const;
