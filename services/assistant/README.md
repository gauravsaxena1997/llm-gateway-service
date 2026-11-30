# Shared website assistant

This service runs alongside the existing Node gateway. It owns ChatKit threads, tenant-scoped knowledge calls, limits, and confirmation before navigation. The gateway owns OpenAI keys, streaming inference, and GPT-Live session controls. Browser audio goes directly to OpenAI. The service stores temporary text and counters in a private SQLite file and uses one worker.

## Local startup

- Install gateway dependencies with `npm ci` and build with `npm run build`. Configure a dedicated HMAC client in the gateway's existing client list and select it with `ASSISTANT_GATEWAY_CLIENT_ID`. Run with `GATEWAY_BIND_HOST=127.0.0.1 PORT=4211 node dist/server.js`. For free UI testing, run `node services/assistant/tests/mock-provider.mjs` and start the gateway with `ASSISTANT_OPENAI_TEST_BASE_URL=http://127.0.0.1:4213/v1 OPENAI_API_KEY_VIVAHVERSE=fixture`. Start Next.js with `ASSISTANT_LOCAL_FIXTURES=true` to label sample replies and disable the live microphone flow. For a billed provider smoke test, remove the mock URL and fixture flag, set `ASSISTANT_LOCAL_LIVE_PROVIDER=true`, and use the private dev project credential. Set `ASSISTANT_MODERATION_MODE=responses` if the credential can access Responses only.
- Create a Python 3.12 virtual environment, install `services/assistant/requirements.txt`, and run `uvicorn app:app --app-dir services/assistant --host 127.0.0.1 --port 4212 --workers 1 --no-access-log`.
- Set these variables in the assistant process. Keep actual secrets in the environment.

  | Setting | Local value or purpose |
  |---|---|
  | `ASSISTANT_GATEWAY_URL` | `http://127.0.0.1:4211` |
  | `ASSISTANT_GATEWAY_CLIENT_ID`, `ASSISTANT_GATEWAY_CLIENT_SECRET` | Dedicated gateway client credentials |
  | `ASSISTANT_SQLITE_PATH` | Private writable path for the SQLite database |
  | `ASSISTANT_SUBSCRIBERS_JSON` | Map each uppercase app ID to its `secret`, `origin`, `knowledgeUrl`, and optional `textPerHour` and `voiceSecondsPerDay` limits |

- Enable either VivahVerse feature flag and configure the Next.js proxy. The VivahVerse subscriber ID is `VIVAHVERSE`. Use `http://127.0.0.1:4210` as its origin and `http://127.0.0.1:4210/api/assistant/knowledge` as its knowledge URL when running the site on port 4210.

## Subscriber contract

The site's backend sends a signed JSON envelope with `origin`, a stable random `guest`, the salted address hash `address`, `language` (`en` or `hinglish`), and the operation's `payload`. The `x-assistant-client-id`, `x-assistant-timestamp`, and `x-assistant-signature` headers authenticate the call. Sign the exact UTF-8 bytes of `timestamp.POST.path.body` with HMAC-SHA256. Subscriber secrets remain on the site backend and the assistant service. The site identifies the visitor with its own signed cookie.

The service calls the configured HTTPS knowledge endpoint using the same signature format. `lookup` returns `{ cards, facts }` for a query. Cards contain `id`, `name`, `summary`, `path`, and optional `image` and `demo`. Supported targeted tool names are `find_products`, `find_templates`, and `get_public_offer`. `resolve_destination` returns `{ path }` for a valid item ID or `{ path: null }` for a withdrawn item. A subscriber owns its sources, including current offers and eligible destinations. Keep the browser's navigation allowlist scoped to that subscriber.

The text MVP keeps the browser voice flag off. VivahVerse can attach a verified
account scope (an opaque owner key) and short-lived lookup grants to its signed
envelope. The assistant never receives Supabase credentials or a database
connection. Signed-in lookups use the subscriber's authorized account and
billing services, and deterministic account answers skip model generation.
Guests and separate accounts have separate SQLite thread scopes.

Cards can include typed actions for existing-page navigation, approved sections,
invitation previews, WhatsApp, and calls. The subscriber frontend owns their
destination checks. A lookup can also supply a ready-to-render answer or fixed
journey suggestions. These paths, and local scope or abuse refusals, skip the
LLM gateway. Normal generated replies use bounded relevant facts and history.

## Verification and release

Run `tests/measure-linux.sh` from a two-CPU Linux host with built gateway dependencies and the Python environment on `ASSISTANT_PYTHON`. The fixture runs mock-provider HTTP and WebSocket connections and serves its own public catalog fixture. It measures both application processes and checks authorization, 2× bursts, navigation and cleanup. Real-provider readiness is a separate check.

For VPS deployment, expose the assistant through the existing HTTPS reverse proxy, keep Uvicorn on loopback, disable request buffering for streams, and disable request-body logging. Use a private state directory and rotate assistant and gateway logs with a combined 1 GiB assistant disk budget, including installed files and capped SQLite state. Keep stdout logs free of prompts and transcripts. Start with separate text and voice flags and require the live capacity and provider gates before launch.
