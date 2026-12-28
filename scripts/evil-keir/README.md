# Project Evil Keir Standalone Runner

Runs asynchronously outside `processTurn` as independent antagonist state brains for any full-simulation country configured in `evilKeirConfig.countries`. Built-in doctrines cover `RU`, `CN`, `DE`, `UK` and `JP`; any other country uses a clean coalition fallback doctrine. A 1953 world uses its own doctrines (`src/lib/antagonist/rules/doctrines1953.ts`), including the AI-led United States.

Each pass calls `GET /api/internal/antagonist/[code]/brief`, invokes Ollama Cloud through `src/lib/antagonist/llm.ts` (`callAntagonistLlm`), and submits the chosen action plus concise `policyGoals` to `POST /api/internal/antagonist/[code]/act`. Countries are processed with bounded concurrency.

## Environment Variables (PR 4 Deployment)

| Variable                     | Default                                 | Purpose                                                            |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------ |
| `ANTAGONIST_INTERNAL_TOKEN`  | (required, >=16 chars; 32+ recommended) | Scoped bearer token shared with AHDGame server                     |
| `OLLAMA_API_KEY`             | (required)                              | Ollama Cloud API key                                               |
| `OLLAMA_BASE_URL`            | `https://ollama.com/v1`                 | Ollama Cloud OpenAI-compatible base URL                            |
| `ANTAGONIST_MODEL`           | `muse-spark-open`                       | Primary model                                                      |
| `ANTAGONIST_FALLBACK_MODELS` | `mistral-large-4,gemma4:31b`            | Comma-separated fallback chain                                     |
| `ANTAGONIST_ALLOW_CN_MODELS` | `false`                                 | Opt-in flag to allow blocked Chinese model families in any country |
| `EVIL_KEIR_BASE_URL`         | `http://127.0.0.1:3000`                 | Base URL for internal bridge calls                                 |
| `EVIL_KEIR_STATE_DIR`        | `/var/lib/evil-keir`                    | Directory holding per-country doctrine state files                 |
| `EVIL_KEIR_COUNTRIES`        | `RU,CN`                                 | Optional comma-separated default country list                      |

## Usage

```bash
# Single shadow pass for Russia with a local state directory
npx tsx scripts/evil-keir/runner.ts --once --shadow --country RU --state-dir /tmp/evil-keir

# Single shadow pass for both RU and CN
npx tsx scripts/evil-keir/runner.ts --once --shadow --state-dir /tmp/evil-keir

# Run several configured countries with bounded concurrency
npx tsx scripts/evil-keir/runner.ts --once --shadow --country RU,CN,DE --concurrency 4
```

Flags:

- `--once`: run one pass and exit.
- `--shadow`: send `dryRun: true` so the server validates, guardrail-checks, and audits without mutating world state.
- `--country <code[,code...]>`: restrict execution to the listed countries; repeatable (default: `RU,CN`, then any additional countries configured in the brief).
- `--concurrency <n>`: bounded parallel country runs (default: `4`, max `18`).
- `--state-dir <path>`: override the state directory.
- `--base-url <url>`: override the server base URL.
- `--interval-ms <ms>`: override loop interval when running continuously (default: `300000`).
