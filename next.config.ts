import type { NextConfig } from "next";
import { withSentryConfig } from "@sentry/nextjs/config";
import createNextIntlPlugin from "next-intl/plugin";
import { execSync } from "child_process";
import { readFileSync } from "fs";
import { configuredBuildCommit, deploymentEnvironment } from "./src/lib/config/deployment";
import {
  PRIVATE_PAGE_CACHE_CONTROL,
  STATIC_PUBLIC_ASSET_CACHE_CONTROL,
  STATIC_PUBLIC_ASSET_SOURCE,
} from "./src/lib/cacheHeaders";
import { retiredChangelogRedirects } from "./src/lib/changelog/retiredSlugs";
import { guessableUrlRedirects, legacyCountryRootRedirects } from "./src/lib/countryRedirect";
import {
  resolvePublicSentryDsn,
  SENTRY_DEFAULT_ORG,
  SENTRY_DEFAULT_PROJECT,
} from "./src/lib/observability/sentryIngest";

const gitRevParseHead = (): string | null => {
  try {
    return execSync("git rev-parse HEAD", {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
};

// Full commit SHA used as the Sentry release identifier. Tagging
// every event with a release ties errors to a specific deploy AND matches the
// source-map artifacts the Sentry webpack plugin uploads under this release, so
// stacks symbolicate. Exported via env so the three Sentry configs (which run
// in separate runtimes) all read the same value.
const deploymentEnv = deploymentEnvironment(process.env);
if (!process.env.BUILD_GIT_COMMIT_SHA && process.env.RAILWAY_GIT_COMMIT_SHA) {
  console.warn("[build] RAILWAY_GIT_COMMIT_SHA is deprecated. Use BUILD_GIT_COMMIT_SHA.");
}
const SENTRY_RELEASE = configuredBuildCommit(process.env) || gitRevParseHead() || "unknown";
process.env.SENTRY_RELEASE = SENTRY_RELEASE;
process.env.NEXT_PUBLIC_SENTRY_RELEASE = SENTRY_RELEASE;
process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT =
  process.env.SENTRY_ENVIRONMENT || deploymentEnv || process.env.NODE_ENV || "development";

// Short commit shown in the version badge — derived from the same SHA as the
// release identifier so the badge and Sentry release can never disagree.
const gitCommit = SENTRY_RELEASE === "unknown" ? "unknown" : SENTRY_RELEASE.slice(0, 7);

const pkg = JSON.parse(readFileSync("./package.json", "utf-8"));

const isPreview = !!deploymentEnv && deploymentEnv !== "production";
const isProductionBuild = deploymentEnv === "production";
if (SENTRY_RELEASE === "unknown" && isProductionBuild) {
  throw new Error("Production Sentry release requires BUILD_GIT_COMMIT_SHA or a Git checkout");
}
const widenSentryClientFileUpload = process.env.SENTRY_WIDEN_CLIENT_FILE_UPLOAD === "true";
// Source-map upload is optional so a missing observability credential cannot
// prevent the application from deploying.
const sentryAuthToken = process.env.SENTRY_AUTH_TOKEN?.trim() || undefined;
if (sentryAuthToken) {
  process.env.SENTRY_AUTH_TOKEN = sentryAuthToken;
} else {
  // sentry-cli also reads this variable directly instead of relying only on
  // withSentryConfig's authToken option.
  delete process.env.SENTRY_AUTH_TOKEN;
}
if (isProductionBuild && !sentryAuthToken) {
  console.warn("[sentry] SENTRY_AUTH_TOKEN is not set; continuing without source-map upload.");
}
const sentryOrg = process.env.SENTRY_ORG || SENTRY_DEFAULT_ORG;
const sentryProject = process.env.SENTRY_PROJECT || SENTRY_DEFAULT_PROJECT;
// The browser bundle only sees build-time NEXT_PUBLIC_* values. Reuse the server
// DSN when no public one is set so client errors are not silently dropped.
const publicSentryDsn = resolvePublicSentryDsn(process.env);
if (publicSentryDsn) process.env.NEXT_PUBLIC_SENTRY_DSN = publicSentryDsn;

const parsedBuildCpus = Number.parseInt(process.env.NEXT_BUILD_CPUS || "1", 10);
const buildCpus = Number.isFinite(parsedBuildCpus) ? Math.max(1, Math.min(4, parsedBuildCpus)) : 1;
const omitServerSourceMaps =
  process.env.NODE_ENV === "production" &&
  !sentryAuthToken &&
  (isProductionBuild || process.env.CI === "true");

const nextConfig: NextConfig = {
  // Browser qualification warms real routes without a production build. Keep
  // those development entries available through the serial sandbox journey.
  ...(process.env.NODE_ENV === "development" && process.env.AHD_BROWSER_JOURNEY === "1"
    ? { onDemandEntries: { maxInactiveAge: 60 * 60 * 1000, pagesBufferLength: 64 } }
    : {}),
  // Don't advertise the framework version via the x-powered-by header.
  poweredByHeader: false,
  // `output: "standalone"` was previously set for Vercel-era cold-start wins.
  // On Railway's long-running container, the standalone server.js does NOT
  // invoke instrumentation.ts's nodejs `register()` — only the edge runtime
  // gets it on first edge-route hit — so node-cron, auto-seed, and crash
  // capture never initialize. Running via `next start` (Nixpacks default
  // when no standalone output exists) restores correct instrumentation.
  // Railway containers are ephemeral — no previous .next to clean.
  // Setting false preserves the .next/cache nixpacks restores before each build,
  // enabling Turbopack incremental compilation across deploys.
  // Singleplayer builds DO want standalone output: it is what makes the shipped
  // bundle small, and the instrumentation it skips (node-cron, auto-seed) is
  // exactly what a local world must not run. Production stays on `next start`
  // for the reasons above.
  // Each static-generation worker holds the server bundle. Use one on every
  // host by default; high-RAM dedicated builders can opt into NEXT_BUILD_CPUS.
  experimental: {
    cpus: buildCpus,
    // CI does not upload maps and the production image discards them after upload.
    ...(omitServerSourceMaps ? { serverSourceMaps: false } : {}),
  },
  ...(process.env.SINGLEPLAYER === "1"
    ? {
        output: "standalone" as const,
        experimental: {
          // Next preloads every page and route module right after "Ready"
          // (1,300+ API routes, 200+ pages) with synchronous requires, and no
          // request is answered until that finishes: measured at 4s on Linux
          // and 7s on Windows runners. A local player needs a handful of those
          // modules, so load them on demand and answer at once.
          // SINGLEPLAYER_PRELOAD_ENTRIES=1 restores the default for the smoke
          // workflow's measurements.
          preloadEntriesOnStart: process.env.SINGLEPLAYER_PRELOAD_ENTRIES === "1",
          cpus: buildCpus,
        },
      }
    : {}),
  cleanDistDir: !deploymentEnv,
  // The standalone Turbopack build gives an explicitly external MongoDB
  // package a generated require alias. That alias is not emitted into the
  // desktop bundle on Windows, so local worlds fail before the server starts.
  // Keep it traced into the standalone artifact instead.
  allowedDevOrigins: ["127.0.0.1"],
  typescript: {
    tsconfigPath: isProductionBuild ? "tsconfig.build.json" : "tsconfig.json",
    // Type errors are caught by CI's tsc --noEmit step; removing this from
    // next build saves ~82s on the critical path without losing safety.
    ignoreBuildErrors: true,
  },
  env: {
    NEXT_PUBLIC_GIT_COMMIT: gitCommit,
    NEXT_PUBLIC_APP_VERSION: pkg.version,
    NEXT_PUBLIC_IS_PREVIEW: isPreview ? "true" : "",
    SENTRY_RELEASE,
    NEXT_PUBLIC_SENTRY_RELEASE: SENTRY_RELEASE,
    NEXT_PUBLIC_SENTRY_ENVIRONMENT: process.env.NEXT_PUBLIC_SENTRY_ENVIRONMENT,
    ...(publicSentryDsn ? { NEXT_PUBLIC_SENTRY_DSN: publicSentryDsn } : {}),
  },
  async headers() {
    return [
      {
        // Dynamic page documents and RSC payloads are private and must never be
        // shared by a CDN. Their bodies may be compressed at the origin, while
        // Cloudflare separately restricts edge encoding to gzip/Brotli for old
        // Android WebViews. API routes keep no-transform unless they explicitly
        // opt into another policy. Excludes /api and /_next. MUST stay first:
        // for a duplicate header key the LAST matching rule wins, so the
        // specific rules below override this blanket one.
        source: "/((?!api/|_next/).*)",
        headers: [
          {
            key: "Cache-Control",
            value: PRIVATE_PAGE_CACHE_CONTROL,
          },
        ],
      },
      {
        // Files in public/ (sprites, logos, region outlines, icons) are the
        // same for every visitor, so the blanket private rule above made every
        // page load download them again. Names are not content-hashed, so they
        // revalidate daily instead of caching for a year.
        source: STATIC_PUBLIC_ASSET_SOURCE,
        headers: [{ key: "Cache-Control", value: STATIC_PUBLIC_ASSET_CACHE_CONTROL }],
      },
      {
        // A service-worker script must NEVER be HTTP-cached: the browser serves
        // the stale cached copy on its update check, so a changed sw.js (the
        // self-unregistering kill-switch that neutralises the old Monetag ad
        // worker — see public/sw.js / Bug #0795) can take up to the cache TTL to
        // reach an already-infected browser. Until then the old worker keeps
        // intercepting fetches and serving stale API/page responses, which reads
        // as "my data is out of date / nothing responds to actions". no-store
        // forces the kill-switch to land on the next load.
        // NOTE: if the CDN (Cloudflare) injects its own TTL on /sw.js, also add
        // an edge rule: /sw.js → Bypass Cache.
        source: "/sw.js",
        headers: [
          { key: "Cache-Control", value: "no-store, no-cache, must-revalidate, no-transform" },
          { key: "Pragma", value: "no-cache" },
          { key: "Expires", value: "0" },
        ],
      },
      {
        // The static landing page's poster frames, fonts and island scripts.
        // Scripts and fonts are content-hashed or never edited in place, so they
        // cache for a year; posters are regenerated rarely and revalidate daily.
        source: "/landing/:path*",
        headers: [
          { key: "Cache-Control", value: "public, max-age=86400, stale-while-revalidate=604800" },
        ],
      },
      {
        source: "/landing/js/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
      },
      {
        source: "/landing/fonts/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
      },
      {
        // Corp-detail and elections APIs return large JSON fetched client-side
        // after the page shell renders. They set no Cache-Control of their own,
        // so without a directive Cloudflare re-compresses them with zstd —
        // whose Content-Encoding some Android System WebView builds cannot
        // decode, surfacing to the client fetch() as a thrown "Network error"
        // (works on desktop / newer WebViews). `no-transform` prevents that
        // re-encoding. Measured 2026-10-24: `no-transform` also suppresses all
        // compression, at the origin (Next skips no-transform responses) and at
        // Cloudflare, so these bodies are compressed by the route handler
        // instead — see lib/api/jsonCompression.ts. Scoped to these header-less
        // trees on purpose — a blanket /api/:path* rule could clash with the
        // s-maxage edge caching on public endpoints. Routes that build their own
        // Cache-Control already carry no-transform via the shared helpers
        // (withNoStore / conditionalJson / publicApi middleware).
        source: "/api/corporations/:path*",
        headers: [{ key: "Cache-Control", value: "no-store, no-transform" }],
      },
      {
        source: "/api/elections/:path*",
        headers: [{ key: "Cache-Control", value: "no-store, no-transform" }],
      },
      {
        // Banking hub/console GETs are per-user (your savings, your corp's
        // charter). Same cross-user leak class as the corporations rule.
        source: "/api/banking/:path*",
        headers: [{ key: "Cache-Control", value: "no-store, no-transform" }],
      },
      {
        // Character creation (POST /api/auth/character) sets no Cache-Control
        // of its own, so the same zstd re-compression bug above hits the
        // "Ready to begin?" submit on affected Android WebViews: the response
        // never decodes, so the button spins forever with no error (report
        // 2026-07-16, AboSab).
        source: "/api/auth/character",
        headers: [{ key: "Cache-Control", value: "no-store, no-transform" }],
      },
      {
        // Cache-Control comes from the private page rule above. A no-transform
        // here would switch off compression for this page.
        source: "/country/:code/region/:id/party/:partyId",
        headers: [
          { key: "Pragma", value: "no-cache" },
          { key: "Expires", value: "0" },
        ],
      },
      {
        source: "/(.*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          // Enforcing framing policy (replaces X-Frame-Options, which cannot
          // allowlist origins). 'self' keeps same-origin framing working: the
          // Political Operations dashboard frames the same-origin
          // /campaign/[id] page in its Campaign Manager tab. *.itch.io (the game
          // page), *.itch.zone (itch.io's HTML game host, whose wrapper page is
          // the direct parent of the game iframe) and *.hwcdn.net (itch.io's
          // file CDN) are allowlisted for the official itch.io embed. Every
          // other origin is still blocked from framing.
          // Only frame-ancestors is enforced here; the report-only policy below
          // is unchanged.
          {
            key: "Content-Security-Policy",
            value:
              "frame-ancestors 'self' https://*.itch.io https://*.itch.zone https://*.hwcdn.net",
          },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
          { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
          // Report-only CSP: collect violations and tune before switching to an
          // enforcing Content-Security-Policy. object-src/base-uri are already
          // locked down; script/connect/frame are permissive for analytics + YouTube.
          // worker-src blob: is kept for consent-gated replay/recording workers.
          {
            key: "Content-Security-Policy-Report-Only",
            value:
              "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'self'; img-src 'self' data: blob: https:; font-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline' 'unsafe-eval' https://*.posthog.com https://www.googletagmanager.com https://pagead2.googlesyndication.com https://*.googlesyndication.com https://fundingchoicesmessages.google.com https://analytics.lakesidegames.net; worker-src 'self' blob:; connect-src 'self' https:; frame-src 'self' https://www.youtube.com https://www.youtube-nocookie.com https://*.googlesyndication.com https://googleads.g.doubleclick.net https://fundingchoicesmessages.google.com",
          },
        ],
      },
    ];
  },
  async redirects() {
    return [
      // Public changelog posts folded into their release by the 2026-09-06
      // consolidation. These addresses are linked from Discord and the wiki.
      ...retiredChangelogRedirects(),
      // Legacy root pages that moved under /country/<code>/.
      ...legacyCountryRootRedirects(),
      // Natural addresses (/help, /leaderboard, /achievements, /country/<code>/senate).
      ...guessableUrlRedirects(),
      {
        // The in-app API reference page was retired in favor of the canonical
        // docs site (docs.lakesidegames.net, source: lakesidegamedev/ahd-docs). Keeping
        // a permanent redirect so bookmarks and the old sitemap entry resolve.
        source: "/api-guide",
        destination: "https://docs.lakesidegames.net/api/public-v1.html",
        permanent: true,
      },
      {
        source: "/bank",
        destination: "/banking",
        permanent: true,
      },
      {
        source: "/wallet",
        destination: "/portfolio",
        permanent: true,
      },
      {
        source: "/uk",
        destination: "/country/uk",
        permanent: true,
      },
      {
        source: "/congress",
        destination: "/country/us/legislature",
        permanent: true,
      },
      {
        source: "/legislature/:code",
        destination: "/country/:code/legislature",
        permanent: true,
      },
      {
        source: "/legislature/:code/:chamber",
        destination: "/country/:code/legislature",
        permanent: true,
      },
      {
        source: "/executive/:code",
        destination: "/country/:code/executive",
        permanent: true,
      },
      {
        source: "/executive/:code/cabinet",
        destination: "/country/:code/executive/cabinet",
        permanent: true,
      },
      {
        source: "/uk/elections",
        destination: "/country/uk/elections",
        permanent: true,
      },
      {
        source: "/uk/government",
        destination: "/country/uk/executive",
        permanent: true,
      },
      {
        source: "/uk/map",
        destination: "/country/uk/map",
        permanent: true,
      },
      {
        source: "/whitehouse",
        destination: "/country/us/executive",
        permanent: true,
      },
      {
        source: "/whitehouse/cabinet",
        destination: "/country/us/executive/cabinet",
        permanent: true,
      },
      {
        source: "/central-bank/:code",
        destination: "/country/:code/central-bank",
        permanent: true,
      },
      {
        source: "/national",
        destination: "/country/us/metrics",
        permanent: true,
      },
      {
        source: "/cookies",
        destination: "/privacy#cookies",
        permanent: true,
      },
      {
        // Old multi-tab (countries/players/corporations) leaderboard removed —
        // superseded by the Hall of Fame's cross-iteration Legacy Score, which
        // now also covers "who's leading right now" via ?scope=current.
        source: "/world/leaderboard",
        destination: "/world/legacy",
        permanent: true,
      },
    ];
  },
  images: {
    localPatterns: [
      {
        pathname: "/**",
      },
    ],
    remotePatterns: [
      {
        protocol: "https",
        hostname: "cdn.ahousedividedgame.com",
        pathname: "/static/actions/**",
        search: "",
      },
      {
        protocol: "https",
        hostname: "*.public.blob.vercel-storage.com",
      },
      {
        protocol: "https",
        hostname: "images.unsplash.com",
        pathname: "/**",
      },
      {
        protocol: "https",
        hostname: "upload.wikimedia.org",
        pathname: "/**",
      },
      {
        protocol: "https",
        hostname: "flagcdn.com",
        pathname: "/**",
      },
      {
        protocol: "https",
        hostname: "img.youtube.com",
        pathname: "/**",
      },
      {
        protocol: "https",
        hostname: "cdn.discordapp.com",
        pathname: "/**",
      },
      {
        protocol: "https",
        hostname: "*.googleusercontent.com",
        pathname: "/**",
      },
    ],
  },
};

// Locale resolution lives in src/i18n/request.ts (cookie-based, no URL
// prefix), so the plugin only wires the request config into the build.
const withNextIntl = createNextIntlPlugin();

export default withNextIntl(
  withSentryConfig(nextConfig, {
    org: sentryOrg,
    project: sentryProject,
    authToken: sentryAuthToken,
    // Tie uploaded source-map artifacts to the same release the runtime tags
    // events with, so client stacks symbolicate against the right bundle.
    release: { name: SENTRY_RELEASE },
    silent: false,
    widenClientFileUpload: widenSentryClientFileUpload,
    // Maps are removed from build output after upload.
    sourcemaps: {
      disable: !sentryAuthToken,
    },
    webpack: {
      automaticVercelMonitors: false,
      treeshake: {
        removeDebugLogging: true,
      },
    },
  })
);
