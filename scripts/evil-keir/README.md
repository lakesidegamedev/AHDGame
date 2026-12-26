# Project Evil Keir Standalone Runner

Runs asynchronously outside `processTurn` as two independent antagonist state brains:

- `RU` (`moscow-doctrine`, state file `moscow-doctrine.json`)
- `CN` (`beijing-doctrine`, state file `beijing-doctrine.json`)

Each pass calls `GET /api/internal/antagonist/[code]/brief`, invokes Ollama Cloud through `src/lib/antagonist/llm.ts` (`callAntagonistLlm`), and submits the chosen action to `POST /api/internal/antagonist/[code]/act`.

## Environment Variables (PR 4 Deployment)

| Variable                       | Default                                               | Purpose                                            |
| ------------------------------ | ----------------------------------------------------- | -------------------------------------------------- |
| `ANTAGONIST_INTERNAL_TOKEN`    | (required, >=16 chars; 32+ recommended)               | Scoped bearer token shared with AHDGame server     |
| `OLLAMA_API_KEY`               | (required)                                            | Ollama Cloud API key                               |
| `OLLAMA_BASE_URL`              | `https://ollama.com/v1`                               | Ollama Cloud OpenAI-compatible base URL            |
| `ANTAGONIST_MODEL`             | `muse-spark-open`                                     | Primary model                                      |
| `ANTAGONIST_FALLBACK_MODELS`   | `mistral-large-4,gemma4:31b,deepseek-v4.1-flash:1214` | Comma-separated fallback chain                     |
| `ANTAGONIST_ALLOW_CN_DEEPSEEK` | `false`                                               | Opt-in flag to allow DeepSeek models on `CN` turns |
| `EVIL_KEIR_BASE_URL`           | `http://127.0.0.1:3000`                               | Base URL for internal bridge calls                 |
| `EVIL_KEIR_STATE_DIR`          | `/var/lib/evil-keir`                                  | Directory holding per-country doctrine state files |

## Usage

```bash
# Single shadow pass for Russia with a local state directory
npx tsx scripts/evil-keir/runner.ts --once --shadow --country RU --state-dir /tmp/evil-keir

# Single shadow pass for both RU and CN
npx tsx scripts/evil-keir/runner.ts --once --shadow --state-dir /tmp/evil-keir
```

Flags:

- `--once`: run one pass and exit.
- `--shadow`: send `dryRun: true` so the server validates, guardrail-checks, and audits without mutating world state.
- `--country RU|CN`: restrict execution to one brain (default: both sequentially).
- `--state-dir <path>`: override the state directory.
- `--base-url <url>`: override the server base URL.
- `--interval-ms <ms>`: override loop interval when running continuously (default: `300000`).
