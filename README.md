# SettleUp

**Split group expenses. Settle up in the fewest possible payments.**

SettleUp is a full-stack group expense splitter: create a group (trip, flat, team),
add expenses with equal or custom splits, and SettleUp continuously computes net
balances and the minimal set of payments that settles everyone — updating live
for all members over WebSockets.

> **Demo snapshot** (seeded data, one-click login): you're owed **₹6,103.66**,
> you owe **₹1,987.50**, net **+₹4,116.16** across the Goa Trip and Flatmates
> groups — and the Goa Trip settles in exactly **3 transfers** instead of
> everyone paying everyone (see [the algorithm](#the-debt-simplification-algorithm)).

## Try it

- **One-click demo:** open the app and press **"Try the live demo"** — no sign-up.
  Demo account: `demo@settleup.dev` / `demo1234` (seeded with two groups,
  expenses, and a partial settlement).
- **Locally:** see [Quick start](#quick-start).
- **Your own deployment:** one Docker image, one port — see [Deploy](#deploy).

## Features

- 🔐 JWT auth with scrypt-hashed passwords (Node built-in crypto, no native deps)
- 👥 Groups & members; add people by name + email (guests can be added before they sign up)
- 🧾 Expenses with **equal splits** (remainder cents distributed exactly) or **custom amounts**, categories, payer selection
- ⚖️ **Debt simplification** — net balances collapsed into at most `members − 1` transfers
- 💸 Record settle-up payments; balances update instantly
- 📊 Dashboard: you owe / you're owed, spending by category, monthly spend, activity feed
- 🔎 Search expenses across all your groups; filter within a group
- ⚡ **Real-time updates** via Socket.IO — when anyone adds an expense, everyone's screen refreshes
- 📱 Mobile-responsive, **installable PWA** (manifest + network-first service worker; app shell works offline); empty-state onboarding for new users
- 🐳 Production single-port mode (API + frontend + WebSockets on one port), Dockerfile + compose

## Architecture

```mermaid
flowchart LR
    subgraph Client["React + TypeScript (Vite)"]
        UI[Dashboard / Group views]
        WS[Socket.IO client]
    end
    subgraph Server["Node + Express + TypeScript — single port"]
        API[REST API /api]
        AUTH[JWT auth + scrypt]
        MONEY[Money engine<br/>splits · balances · debt simplification]
        IO[Socket.IO server]
        STATIC[Serves built frontend]
    end
    DB[(SQLite via node:sqlite<br/>zero native dependencies)]
    UI -->|fetch + Bearer JWT| API
    WS <-->|activity events| IO
    API --> AUTH
    API --> MONEY
    API --> DB
    API -->|emit on change| IO
```

Money is stored and computed exclusively in **integer minor units (paise)**,
so balances always sum to exactly zero — no floating-point drift, ever.

## The debt-simplification algorithm

Pairwise IOUs explode combinatorially: in a group of 8, one dinner can create
7 debts. SettleUp instead computes each member's **net balance**
(paid − share ± settlements), then greedily matches the largest creditor with
the largest debtor:

```
while creditors and debtors remain:
    transfer = min(largest credit, largest debt)
    record transfer debtor → creditor
    reduce both balances; drop whoever hits zero
```

Each transfer settles at least one person completely, so the result has at
most **n − 1 transfers** for n people with non-zero balances. (The true
minimum is NP-hard in general — it contains subset-sum — so greedy matching
is the standard production approach.)

**Example.** Four friends, three expenses, one partial payment:

| Person | Net balance |
|---|---|
| Arjun | +₹7,212.50 (is owed) |
| Divanshu | −₹1,987.50 |
| Priya | −₹3,187.50 |
| Meera | −₹2,037.50 (after already paying ₹2,000) |

Instead of everyone paying everyone, SettleUp suggests exactly **3 transfers**:
Priya → Arjun ₹3,187.50, Meera → Arjun ₹2,037.50, Divanshu → Arjun ₹1,987.50. Done.

Equal splits handle indivisible amounts exactly: ₹100.01 split 3 ways becomes
₹33.34 / ₹33.34 / ₹33.33 — shares always sum back to the total.

## Quick start

Requires **Node.js ≥ 22** (for the built-in `node:sqlite`).

```bash
npm install
npm run dev        # API on :4000, frontend on :5173 (proxied)
```

Open http://localhost:5173 and press **Try the live demo**, or log in with
`demo@settleup.dev` / `demo1234`. The demo data seeds automatically on first run.

### Production (single port)

```bash
npm install
npm run build      # builds backend + frontend
npm start          # serves API + frontend + WebSockets on $PORT (default 4000)
```

### Docker

```bash
docker compose up --build     # http://localhost:4000, data in a named volume
# or
docker build -t settle-up .
docker run -p 4000:4000 -v settleup-data:/data -e JWT_SECRET=$(openssl rand -hex 32) settle-up
```

Configuration (see `.env.example`): `PORT`, `JWT_SECRET` (change in production),
`DB_PATH` (point at a persistent volume).

## Deploy

One container, one port, one SQLite file on a volume — deploys anywhere:

- **Render:** New → Web Service → connect repo → Runtime: Docker. Add a
  persistent disk mounted at `/data`, set `JWT_SECRET`. Health check path: `/api/health`.
- **Railway:** New Project → Deploy from repo (uses the Dockerfile). Add a
  volume mounted at `/data` and set `JWT_SECRET`. Railway injects `PORT` automatically.
- **Fly.io:** `fly launch` (detects the Dockerfile), `fly volumes create data --size 1`,
  mount it at `/data` in `fly.toml`, `fly secrets set JWT_SECRET=...`, `fly deploy`.

> Note: SQLite on a single volume is perfect for a single-instance deployment.
> For multi-instance scaling, swap `backend/src/db.ts` for Postgres — the data
> layer is isolated behind that one module.

## API

All endpoints except auth/health require `Authorization: Bearer <JWT>`.

| Method | Path | Description |
|---|---|---|
| POST | `/api/auth/register` | Create account → `{ token, user }` |
| POST | `/api/auth/login` | Log in → `{ token, user }` |
| GET | `/api/auth/me` | Current user |
| GET | `/api/health` | Health check |
| GET | `/api/dashboard` | Totals, group summaries, category/monthly spend, activity |
| POST | `/api/groups` | Create group |
| GET | `/api/groups/:id` | Members, expenses, balances, simplified transfers, settlements, activity |
| POST | `/api/groups/:id/members` | Add member by name + email |
| POST | `/api/groups/:id/expenses` | Add expense (`splitType: equal \| custom`, amounts in cents) |
| DELETE | `/api/groups/:id/expenses/:expenseId` | Delete expense |
| POST | `/api/groups/:id/settlements` | Record a settle-up payment |
| GET | `/api/expenses/search?q=` | Search expenses across your groups |

Real-time: Socket.IO emits `activity` events (`expense_added`, `settlement`,
`member_added`, …) on every change; clients refetch and re-render.

## Tests

```bash
npm test           # 19 tests: money engine unit tests + API integration tests
npm run build      # type-checks and builds both workspaces
```

Unit tests cover equal-split remainder handling, custom-split validation,
balance computation, and debt simplification (including chain collapse
A→B→C ⇒ A→C and the n−1 bound). API tests cover the full auth flow, group
membership authorization, expense/settlement lifecycle, and search — against
an in-memory SQLite database.

CI (GitHub Actions) runs install → test → build on every push and PR.

## Design decisions

- **Integer minor units everywhere** — floats never touch money.
- **`node:sqlite` + scrypt from Node built-ins** — zero native dependencies,
  so `npm install` and Docker builds are fast and never break on compilation.
- **Greedy debt simplification** — optimal-enough (≤ n−1 transfers), O(n log n),
  explainable to users; exact minimization is NP-hard.
- **Single-port production mode** — the API serves the built SPA, so deployment
  is one container with no CORS or reverse-proxy configuration.
- **Activity log as the real-time backbone** — every mutation writes an activity
  row and emits it over Socket.IO; the feed and live refresh share one source of truth.
- **Guest members** — you can split with people before they create accounts;
  their email claims the identity when they register with it later.

## Roadmap

- [ ] Recurring expenses (rent, subscriptions)
- [ ] Multi-currency groups with FX rates
- [ ] Receipt photo upload + OCR amount extraction
- [ ] Email/push reminders for outstanding balances
- [ ] Postgres adapter for multi-instance deployments
- [x] PWA install (manifest + service worker)
- [ ] Offline expense entry with sync

## License

MIT © Divanshu Bansal
