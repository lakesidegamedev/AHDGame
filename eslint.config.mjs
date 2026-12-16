import { createRequire } from "node:module";
import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import prettierConfig from "eslint-config-prettier";
import noCountryLiterals from "./eslint-rules/no-country-literals.js";
import noSilentFetchCatch from "./eslint-rules/no-silent-fetch-catch.js";
import noImplicitLocaleDatetime from "./eslint-rules/no-implicit-locale-datetime.js";
import noUnawaitedAuthGuard from "./eslint-rules/no-unawaited-auth-guard.js";
import noDottedBoardPath from "./eslint-rules/no-dotted-board-path.js";
import noUncodedErrorResponse from "./eslint-rules/no-uncoded-error-response.js";
import noUnscopedRateLimitKey from "./eslint-rules/no-unscoped-rate-limit-key.js";
import numbersColourContract from "./eslint-rules/numbers-colour-contract.js";
import numbersColourBaseline from "./eslint-rules/numbers-colour-baseline.json" with { type: "json" };

const require = createRequire(import.meta.url);

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  prettierConfig,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Generated, minified landing islands (see scripts/landing/build-landing-islands.mjs)
    "public/landing/js/**",
    // Generated wasm-pack bindings
    "rust/producer-market-wasm/pkg/**",
    // Stale git worktrees — not part of the project build
    ".worktrees/**",
    "worktrees/**",
    // Claude Code agent worktrees and tooling files
    ".claude/**",
    // Codex-managed branch worktrees and tooling directories
    ".codex-worktrees/**",
    ".cursor/**",
    ".devin/**",
    ".superpowers/**",
    ".agents-local-backup-*/**",
    // Ad-hoc debug/test scripts in project root
    "check-min-wage.js",
    "test-uk-filter.js",
    // Archived one-off scripts — not maintained with current lint rules
    "scripts/archive/**",
    // Ad-hoc debug diagnostic scripts — one-off, not maintained with current lint rules
    "scripts/debug/**",
    // Claude Design mockups pulled down for reference while implementing them.
    // Generated artefacts (the dc-runtime bundle targets React 17 APIs), not source.
    ".design-ref/**",
    // Legacy backend build artifacts — gitignored but may exist on disk
    "backend/**",
    // Design handoff prototypes (Claude Design exports) — reference-only mocks
    // pulled into the repo so the implementation has the source-of-intent
    // alongside the plan. They reference globals from each other (CrossPressureBar,
    // Card, etc.) rather than importing — no value in linting them.
    "docs/design-handoffs/**",
    ".design-bundle/**",
    // Typecheck declaration cache and local lint/prettier caches
    ".cache/**",
  ]),
  // Project-level rule overrides
  {
    // eslint-plugin-react 7.37.x detects its version through the removed
    // context.getFilename() API. Pin the installed React version until the
    // plugin supports ESLint 10.
    settings: {
      react: { version: require("react/package.json").version },
    },
    plugins: {
      local: {
        rules: {
          "no-country-literals": noCountryLiterals,
          "no-silent-fetch-catch": noSilentFetchCatch,
          "no-implicit-locale-datetime": noImplicitLocaleDatetime,
          "no-unawaited-auth-guard": noUnawaitedAuthGuard,
          "no-dotted-board-path": noDottedBoardPath,
          "no-uncoded-error-response": noUncodedErrorResponse,
          "no-unscoped-rate-limit-key": noUnscopedRateLimitKey,
          "numbers-colour-contract": numbersColourContract,
        },
      },
    },
    rules: {
      // Downgrade to warning: many existing usages require deep type knowledge to fix
      "@typescript-eslint/no-explicit-any": "warn",
      // Require === / !== over == / != to avoid silent type-coercion bugs
      // (0 == "", false == "0", null == undefined all coerce to true). "smart"
      // still permits `x == null` (an intentional null-or-undefined check).
      // Warn, not error: there is a ~220-usage backlog to migrate incrementally,
      // same convention as no-explicit-any / no-silent-fetch-catch below.
      eqeqeq: ["warn", "smart"],
      // Allow variables prefixed with _ to be intentionally unused
      "@typescript-eslint/no-unused-vars": [
        "warn",
        {
          vars: "all",
          varsIgnorePattern: "^_",
          args: "after-used",
          argsIgnorePattern: "^_",
          destructuredArrayIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
          ignoreRestSiblings: true,
        },
      ],
      // eslint-plugin-react-hooks 7.1 promotes the React Compiler diagnostics
      // below to errors. The existing UI intentionally contains legacy effect
      // and memoization patterns; keep the new diagnostics visible while the
      // surface is migrated incrementally, rather than blocking unrelated
      // backend and simulation changes.
      "react-hooks/exhaustive-deps": "warn",
      "react-hooks/immutability": "warn",
      "react-hooks/preserve-manual-memoization": "warn",
      "react-hooks/purity": "warn",
      "react-hooks/refs": "warn",
      "react-hooks/set-state-in-effect": "warn",
      "react-hooks/static-components": "warn",
      // Custom rule to prevent hardcoded country literals
      "local/no-country-literals": "error",
      // Surface error-swallowing .catch() handlers that hide fetch failures from
      // the UI and the error tracker. Warn (not error) because there is a large existing
      // backlog to migrate to fetchJson incrementally; the warnings are the backlog.
      "local/no-silent-fetch-catch": "warn",
      // Every user-facing timestamp must render in the VIEWER's local timezone, not
      // the server's UTC (feedback suggestion #280). Date/time formatting in a client
      // component without a pinned timezone renders UTC on the server and local in the
      // browser — hydration #418 AND a wrong-timezone display. Error, not warn: the
      // whole existing surface was migrated to <LocalTime>/<RelativeTime>, so this now
      // holds the line. The rare string-context exception (i18n interpolation, tooltip
      // attribute) carries an inline disable with a documented reason.
      "local/no-implicit-locale-datetime": "error",
      // Async auth/validation guards must be awaited. An un-awaited guard returns
      // a truthy Promise, so `if (requireAuth())` never blocks and the route runs
      // unauthenticated. Error, not warn: zero existing violations, and the
      // failure mode (auth/validation bypass) fails open — worth blocking.
      "local/no-unawaited-auth-guard": "error",
      // Error bodies must carry the shared { error, code, ref } envelope so a
      // player-quoted code maps to an event. Use errorResponse/statusResponse.
      "local/no-uncoded-error-response": "error",
      // A bare user-id key shares one counter across every route; scope it.
      "local/no-unscoped-rate-limit-key": "error",
      // The political board's values/residuals maps are keyed by literal dotted
      // strings, so a dotted Mongo path silently creates a nested object instead
      // of touching the key — the write is lost, or the projection matches
      // nothing, with no error anywhere. Error, not warn: zero legitimate uses,
      // and it has already shipped twice with green tests.
      "local/no-dotted-board-path": "error",
      // A defaulted `preset` parameter is how a historical world silently gets
      // modern data: a caller that forgets the argument gets "2019-default" and
      // seeds 2019 policy catalogues, budgets and sector weights into a 1953
      // world, with a normal success log. Making the parameter required turns
      // every such omission into a compile error — 62 real ones were found and
      // fixed this way (#3908) after 8 earlier ones (#3907). Keep it required.
      // The single sanctioned fallback is DEFAULT_SEED_PRESET.
      "no-restricted-syntax": [
        "error",
        {
          selector: "AssignmentPattern > Identifier[name='preset']",
          message:
            "Do not give `preset` a default value \u2014 a caller that forgets it then silently seeds a 2019 world. Make the parameter required; use DEFAULT_SEED_PRESET from @/lib/db/collections/gameState where a fallback is genuinely needed.",
        },
        {
          // The selector above only matches default PARAMETERS
          // (`function f(preset = "\u2026")`). The dominant form in practice was
          // `x ?? "2019-default"`, a LogicalExpression, which it could not see
          // \u2014 73 of them had accumulated in src/ alone, including both reset
          // orchestrators, every one a silent modern-data fallback in a
          // historical world. Same bug class, so the same rule has to cover it.
          selector: 'LogicalExpression[operator="??"] > Literal[value="2019-default"]',
          message:
            'Do not hard-code `?? "2019-default"` \u2014 it silently gives a historical world modern data. Use DEFAULT_SEED_PRESET (@/lib/constants/seedPreset), or getGameStatePresetOrDefault(db) when reading the world\u2019s own preset.',
        },
      ],
    },
  },
  // Numbers-and-colour contract: error everywhere except the committed baseline
  // of existing offenders, which only shrinks.
  {
    files: ["src/**/*.tsx"],
    ignores: ["**/*.test.tsx"],
    rules: { "local/numbers-colour-contract": "error" },
  },
  {
    // Escape glob metacharacters: Next route folders like `[id]` would
    // otherwise read as character classes and never match their own file.
    files: numbersColourBaseline.map((file) => file.replace(/[[\]()*?{}!]/g, "\\$&")),
    rules: { "local/numbers-colour-contract": "off" },
  },
  {
    files: ["tests/e2e/**/*.spec.ts"],
    rules: {
      // Playwright fixture callbacks follow Playwright's lifecycle.
      "react-hooks/rules-of-hooks": "off",
    },
  },
  // Test files: any is unavoidable in mock setup and test assertions
  {
    files: ["**/*.test.ts", "**/*.test.tsx", "**/__tests__/**/*.ts", "**/__tests__/**/*.tsx"],
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
      // A defaulted `preset` on a local test helper cannot corrupt a live
      // world, which is the whole point of the rule. Keep it on for src/scripts.
      "no-restricted-syntax": "off",
      // Test doubles stub upstream responses and need not carry the envelope.
      "local/no-uncoded-error-response": "off",
    },
  },
  // Migration/seed scripts: any is unavoidable for raw MongoDB document operations; ts-nocheck allowed for one-off runners
  {
    files: ["scripts/**"],
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/ban-ts-comment": "off",
    },
  },
  // Ad-hoc simulation scripts written as plain CJS .js / .cjs files
  {
    files: ["scripts/*.js", "scripts/*.cjs"],
    rules: {
      "@typescript-eslint/no-require-imports": "off",
    },
  },
]);

export default eslintConfig;
