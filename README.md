# llm-gateway-service

Internal Ollama Cloud gateway for shared usage across projects. Inference and embeddings both use the gateway-managed Ollama Cloud key pool; no application or VPS-local Ollama model is required.

## Quick start

1. Copy `.env.example` to `.env`
2. Set valid client secret and provider API keys
3. Install dependencies and run

```bash
npm install
npm run dev
```

Service default URL: `http://localhost:4005`

Inference requests may ask for up to 16,384 output tokens. Individual providers
may enforce a lower model-specific limit.

## Client auth configuration

Provide a comma-separated list of client IDs, and a matching secret for each. Client IDs must be uppercase with underscores.

```bash
GATEWAY_CLIENT_IDS=WEALTH_FLOW,PROJECT_B
GATEWAY_CLIENT_SECRET_WEALTH_FLOW=your-secret-here
GATEWAY_CLIENT_SECRET_PROJECT_B=your-secret-here
```

## Endpoints

- `GET /health/live`
- `GET /health/ready`
- `POST /v1/infer`
- `POST /v1/embed`

## Auth headers for `/v1/infer` and `/v1/embed`

- `x-gw-client-id` (e.g., `WEALTH_FLOW`)
- `x-gw-timestamp` (milliseconds since epoch)
- `x-gw-signature` (HMAC SHA256 hex of `${timestamp}.${method}.${path}.${rawBody}`)

## Infer request body

```json
{
  "provider": "ollama",
  "messages": [
    { "role": "system", "content": "You are concise." },
    { "role": "user", "content": "Say hello" }
  ],
  "maxTokens": 120,
  "temperature": 0.3
}
```

## Embedding request body

The embedding model is allowlisted and must stay identical for indexing and retrieval. Changing it requires a new vector collection and a reindex.

```json
{
  "model": "embeddinggemma",
  "input": ["A knowledge chunk to embed"]
}
```
## OpenAI inference

Run the gateway from its checkout with `GATEWAY_BIND_HOST=127.0.0.1`. Use the ignored `.env` with owner-only
permissions (`chmod 600 .env`). Set `OPENAI_PROJECT_ID_<CLIENT>` and
`OPENAI_API_KEY_<CLIENT>` for each app, then add the authenticated client ID to
`OPENAI_ENABLED_CLIENT_IDS`. Start with an empty list and enable projects only
after their credentials are ready. The gateway rejects duplicate projects and keys.

| Client | OpenAI project | Compatible inference |
| --- | --- | --- |
| `GAURAV_PORTFOLIO` | Portfolio Chat | Portfolio chat with no provider in the request |
| `VIVAHVERSE` | VivahVerse Gateway | Ollama requests tagged for hashtag name analysis or generation |
| `DINEHALO` | Pass the Menu | Ollama requests with the existing `passthemenu` app tag |

These calls use GPT-6 Luna through Responses. Explicit `provider: "openai"`
requires an enabled client and the same feature tags. It accepts only
`gpt-6-luna` as an explicit model override. Start each app with its normal gateway
client ID and HMAC secret and point its gateway URL to the loopback gateway
(`AI_GATEWAY_BASE_URL` for VivahVerse and portfolio, `LLM_GATEWAY_URL` for Pass the Menu).

The gateway emits one `openai_usage` event for each successful upstream HTTP
response, including completed or incomplete responses. Group by `clientId`,
`projectId`, and `feature`. USD estimates use Standard input, cached-input,
and output rates. Provider billing and project usage can be checked separately
in the OpenAI dashboard.
