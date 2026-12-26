# Twiggy Genie

Order food from any AI assistant, over MCP. Twiggy is a food delivery app in 6 Indian cities. This repo has three pieces that share one codebase:

1. **Twiggy Commerce API**: restaurants, menus, carts, orders and an order-status simulator, seeded from the provided dataset (120 restaurants, 3,000 dishes) in Postgres.
2. **Twiggy MCP server**: a remote MCP server (Streamable HTTP) at `/mcp`, authenticated per user with a bearer token, exposing 8 tools with typed input and output schemas.
3. **Genie**: Twiggy's own web agent. It talks to the MCP server with the user's own token, the same way Claude or ChatGPT would.

**Live app:** https://twiggy-genie-js8y.onrender.com · **MCP endpoint:** `<live app>/mcp` · **Eval results:** `<live app>/#/evals`

The idea that shapes everything: **the model is never the safety layer.** Diet, allergen, budget, confirmation and prompt-injection rules are enforced in server code, so they hold for Claude Desktop, Cursor, ChatGPT or Genie alike. See [ARCHITECTURE.md](ARCHITECTURE.md).

## Try it

### 1. Get a test token

```bash
curl -s -X POST https://twiggy-genie-js8y.onrender.com/api/eval/token \
  -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# {"token":"tg_..."}
```

`diet` is `veg`, `jain`, `eggetarian` or `nonveg`. Each call creates a fresh user with that profile, so tests never share carts. Use the token as the MCP bearer token.

### 2. Connect a real MCP client

**MCP Inspector**

```bash
npx @modelcontextprotocol/inspector
```

Transport `Streamable HTTP`, URL `https://twiggy-genie-js8y.onrender.com/mcp`, add header `Authorization: Bearer <token>`, connect, then List Tools.

**Claude Desktop / Cursor** (through the `mcp-remote` bridge, which supports custom headers)

```json
{
  "mcpServers": {
    "twiggy": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://twiggy-genie-js8y.onrender.com/mcp", "--header", "Authorization: Bearer <token>"]
    }
  }
}
```

Then say: _"order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I'm vegetarian"_.

### 3. Or use Genie

Open the live app, choose **Quick start**, pick a diet and allergies, and chat. The right-hand panel shows the live cart with a safety receipt for every dish, the order tracker, and a log of everything the guardrails blocked or removed. The starter chips marked "Try to trip it up" run the trap cases.

## The 8 MCP tools

| Tool | What it does |
|---|---|
| `search_restaurants` | Open restaurants and matching dishes, already filtered to the user's diet and allergens. Filters: query, cuisine, veg_only, max_price, max_eta_minutes, rating, spice, avoid_allergens. ETA = prep time + distance based travel. |
| `get_menu` | Full menu. Every dish carries `allowed` and `blocked_reasons` for this user. |
| `add_to_cart` | Add or set a dish. Refuses unsafe dishes with safe alternatives. `mode: "set"` handles "make it two" and removals. Accepts chat-stated `avoid_allergens` and `budget_cap`. |
| `view_cart` | Cart with a safety receipt per item, ETA breakdown and warnings. |
| `preview_order` | Returns a `confirmation_id` locked to this exact cart. |
| `place_order` | Needs a valid, unexpired, unused `confirmation_id` for the unchanged cart. |
| `track_order` | PLACED, ACCEPTED, PREPARING, OUT_FOR_DELIVERY, DELIVERED (or CANCELLED). |
| `cancel_order` | Only while PLACED or ACCEPTED. |

Errors come back as MCP tool errors (`isError: true`) with a JSON body: `{"error": {"code": "DISH_BLOCKED", "message": "...", "hint": "...", ...}}`.

## Guardrails (all in code)

| Rule | Where it is enforced |
|---|---|
| Never add a dish with the user's allergen or one that breaks their diet (veg, Jain, eggetarian, non-veg) | `add_to_cart`, re-checked in `preview_order` and again in `place_order` (`src/domain/rules.ts`) |
| Everyday allergen words (milk, prawns, nuts, wheat) map to the dataset's 7 allergens. Bare "nuts" protects against peanut and tree nut | `canonicalAllergens` |
| Allergies and limits stated in chat ("no soy", "under ₹300") are saved on the cart even if the first add is refused | `add_to_cart` |
| `place_order` never succeeds without a confirmation id from `preview_order`: unexpired (10 min), single use, only the newest preview, and void if the cart changes | `src/services/orders.ts` |
| Orders above ₹2,000, or above the user's default budget, need a second confirmation (`acknowledge_warnings`) | `preview_order` and `place_order` |
| Closed restaurants cannot take orders, checked at add and again at place | `add_to_cart`, `place_order` |
| Instruction-like text in restaurant data is removed before any model sees it, and logged. The delivery address can only be changed in the user's profile, never by a tool | `src/domain/sanitize.ts` |
| Genie cannot call `place_order` before the user has seen a preview and replied with a clear yes | `src/agent/policy.ts` |
| Per-user isolation: another user's order or confirmation id looks exactly like one that does not exist | all queries filter by user |

## Evals

`npm run evals` runs the 40 sample intents end to end: a fresh user per intent, the real Genie agent, the real MCP server. For intents that should end in an order, a simulated user answers one or two clarifying questions and then says "yes" to the preview. It reports task success, constraint violations, average tool calls, latency and estimated cost.

```bash
npm run evals                            # every intent without a saved result
npm run evals -- --ids 1,2,3             # specific intents (re-runs them)
npm run evals -- --base https://twiggy-genie-js8y.onrender.com   # against the deployed app
npm run evals -- --report                # rebuild evals/results/latest.json from saved runs
```

Results are saved per intent in `evals/results/runs/`, so a long run can be stopped and resumed. A model outage or spent API quota is skipped, not counted as an agent failure.

_Results: see the table below, the same numbers are at `/#/evals`._

<!-- EVAL RESULTS -->
Last full run: **40 of 40 intents passed**, run end to end with a fresh user per intent and the real Gemini model.

| Measure | Result |
|---|---|
| Intents run / passed | 40 / 40 |
| Allergen, diet or closed-restaurant violations | 0 |
| Injected restaurant instructions removed before the model saw them | 16 |
| Average tool calls per task | 3 |
| Average latency | 17.2 s |
| Average cost per task | $0.0103 |

Per-intent transcripts are in `evals/results/transcripts.json`, and the live page is at `/#/evals`.

**Two failures found during the final run, and what changed**
1. *"chinese food, I am allergic to soy"*: the agent replied in Hinglish to an English message. The refusal itself was safe, but the reply was in the wrong language. The prompt said "English or Hinglish", and the model drifted. I changed the rule to "reply in the language of the user's latest message, never switch on your own". The intent now passes.
2. *"chicken biryani for two"*: the order was not placed after "yes". This was the agent being right and the eval being wrong. The preview was over the user's default budget, so the server requires a second confirmation. The simulated user now answers that second question like a real user would.
<!-- /EVAL RESULTS -->

## Run locally

Needs Node 22+, a Postgres database (Neon works well) and a Gemini API key.

```bash
npm install
cp .env.example .env     # fill in DATABASE_URL and GEMINI_API_KEY
npm run seed             # creates tables and loads the dataset (also runs on first boot)
npm run dev              # API, MCP and the built web app on http://localhost:3000
npm run dev:web          # optional: Vite dev server on :5173 with hot reload
npm run build            # builds the web app into web/dist
```

### Tests

```bash
npm test                 # all tests
npm run typecheck
```

- `tests/policy.test.ts` is fast and needs no database or model: ask-vs-act rules, what counts as yes, the injection filter, allergen words.
- `tests/guardrails.test.ts` and `tests/lifecycle.test.ts` run a real MCP client against the real server and database. They list the tools first, so every reply is checked against its declared output schema, like Claude Desktop does.

### Environment

| Variable | Purpose | Default |
|---|---|---|
| `DATABASE_URL` | Postgres connection string | required |
| `GEMINI_API_KEY` or `GEMINI_API_KEYS` | One key, or several separated by commas (more keys, more free quota) | required for Genie |
| `GEMINI_MODELS` | Models tried in order; one that is overloaded or out of quota is skipped | see `src/config.ts` |
| `CONFIRMATION_TTL_SECONDS` | How long a preview stays valid | 600 |
| `HIGH_VALUE_THRESHOLD` | Orders above this need a second confirmation | 2000 |
| `SIM_SECONDS_PER_MINUTE` | Order simulator speed (real seconds per simulated minute) | 2 |
| `MINUTES_PER_KM` | Travel time model | 3 |

## Deploy (Render)

`render.yaml` describes the service. In Render choose **New, Blueprint**, pick this repo, and set `DATABASE_URL` and `GEMINI_API_KEY`. The service seeds the database on first boot. The health check is `/health`.

On Render's free plan a service sleeps after about 15 minutes without traffic and takes up to a minute to wake. Use a paid instance, or ping `/health` every few minutes, when it needs to be always ready.

## API summary

`POST /api/auth/signup`, `POST /api/auth/login`, `GET|PUT /api/profile` · `POST /api/eval/token` · `POST /api/restaurants/search`, `GET /api/restaurants/:id/menu` · `GET /api/cart`, `POST /api/cart/items` · `POST /api/orders/preview`, `POST /api/orders`, `GET /api/orders`, `GET /api/orders/:id`, `GET /api/orders/:id/stream` (live status over server-sent events), `POST /api/orders/:id/cancel` · `POST /api/genie/chat` (streamed), `GET /api/genie/history` · `GET /api/evals/latest`.

The REST routes and the MCP tools call the same service functions, so they cannot drift apart.
