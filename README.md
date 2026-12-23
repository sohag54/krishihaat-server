# KrishiHaat — Backend API Server

**KrishiHaat** is a full-stack **Farm-to-Home Harvest Pre-Order Platform** for Bangladesh connecting verified farmer cooperatives (**Operators**) directly with city buyers (**Users**). This repository contains the modular **Express.js (ESM) + Mongoose** backend API.

## Live Deployment URLs

- **Backend API (Render):** https://krishihaat-server-o10h.onrender.com/
- **Health Check:** https://krishihaat-server-o10h.onrender.com/api/health
- **Frontend App (Vercel):** https://krishihaat-client-ruby.vercel.app/

## Tech Stack & Packages

- **Runtime & Framework:** Node.js (ESM), `express` (`^5.2.1`), `cors` (`^2.8.6`), `dotenv` (`^17.3.1`)
- **Database:** MongoDB Atlas with `mongoose` (`^9.3.1`, replica-set ACID transactions)
- **Authentication Bridge:** Short-lived (`15m`, `HS256`) JWTs verified via `jsonwebtoken` (`^9.0.3`, `iss: krishihaat-client`, `aud: krishihaat-api`) with authoritative MongoDB `_id` + `email` + `role` + `isVerified` lookup
- **Payments:** SSLCommerz Sandbox / Live Gateway (server-to-server validation & transaction query verification)
- **AI (Google Gemini):** Configured via server-only `GEMINI_API_KEY` and `GEMINI_MODEL` (defaults to `gemini-2.5-flash`) via REST API (`modules/ai`) with per-user sliding-window rate limiting. All Gemini calls execute strictly server-side; `GEMINI_API_KEY` must never be exposed to the client:
  - **Harvest Assistant (`POST /api/ai/assistant`):** Buyer-only endpoint grounded in live open in-stock `batches` and active `crops` from MongoDB.
  - **AI Batch Description Writer (`POST /api/ai/batch-description`):** Verified-operator endpoint generating marketplace-ready harvest descriptions from crop, district, and keywords.
  - **Current Provider Limitation:** The currently configured Google AI Studio / Google Cloud project has free-tier access disabled, so live AI requests may return `503 AI_UPSTREAM_ERROR` until the server is configured with a `GEMINI_API_KEY` from a Google project that has Gemini API access enabled. The frontend UI handles upstream provider errors gracefully.
- **Testing:** Node.js built-in test runner (`node --test`), `nodemon` (`^3.1.14`, dev)

## Core MongoDB Collections

1. `users` — Shared with BetterAuth (`user`, `operator`, `admin` roles + `isVerified`)
2. `crops` — Admin-managed master crop catalog
3. `batches` — Operator harvest batches (`open`, `dispatched`, `delivered`, `cancelled`)
4. `orders` — Buyer pre-orders with server-calculated totals & embedded `review` subdocuments
5. `payments` — Unique `tranId` payment audit records (`VALID`, `FAILED`, `CANCELLED`)

## Setup & Local Development

```bash
npm install
cp .env.example .env
npm run dev
```

### Environment Variables (`.env`)

| Variable | Description |
| :--- | :--- |
| `PORT` | Express server port (default `5000`) |
| `NODE_ENV` | `development` or `production` |
| `SERVER_URL` | Public/local backend base URL (used for SSLCommerz callbacks) |
| `CLIENT_URL` | Allowed frontend origin for CORS and payment redirects |
| `MONGODB_URI` | MongoDB Atlas replica-set connection string |
| `JWT_SECRET` | Shared HS256 secret matching Next.js client `JWT_SECRET` |
| `SSLCOMMERZ_STORE_ID` | SSLCommerz store ID |
| `SSLCOMMERZ_STORE_PASSWD` | SSLCommerz store password |
| `SSLCOMMERZ_IS_LIVE` | `false` for sandbox, `true` for production |
| `GEMINI_API_KEY` | Google Gemini API key (server-side only; never expose to the client) |
| `GEMINI_MODEL` | Gemini model ID (optional; defaults to `gemini-2.5-flash`) |

## Scripts

- `npm run dev` — Start development server with `nodemon`
- `npm start` — Start production server (`node src/server.js`)
- `npm run seed` — Run idempotent demo data seed (`src/seed.js`)
- `npm test` — Run unit, mocked-DB/transaction, and live MongoDB (when `MONGODB_URI` is set) tests

## Demo Seed Data & Test Accounts

Run `npm run seed` with `MONGODB_URI` configured (optionally set `SEED_DEFAULT_PASSWORD` in `.env` to also provision BetterAuth credential logins for demo accounts; never commit real passwords). Re-running `npm run seed` is idempotent and will not duplicate records or overwrite existing user accounts:

- **Admin:** `admin@krishihaat.demo` (or `SEED_ADMIN_EMAIL`) — `role: "admin"`, `isVerified: true`
- **Verified Operators:** `operator1@krishihaat.demo`, `operator2@krishihaat.demo` — `role: "operator"`, `isVerified: true`
- **Pending Operator:** `operator.pending@krishihaat.demo` — `role: "operator"`, `isVerified: false`
- **Buyers:** `buyer@krishihaat.demo`, `buyer2@krishihaat.demo` — `role: "user"`
- **Evaluation Password:** Configured privately via `SEED_DEFAULT_PASSWORD` at seed time and provided separately to the evaluator in the assignment submission form (never committed to Git).

## API Overview

| Prefix | Access | Purpose |
| :--- | :--- | :--- |
| `GET /api/health` | Public | Service & database health check |
| `/api/crops` | Public `GET` / Admin `POST, PATCH, DELETE` | Master crop catalog CRUD |
| `/api/batches` | Public `GET` / Operator `POST, PATCH, DELETE` | Search/filter/sort/paginated batches, status cascade, batch orders |
| `/api/operator/stats` | Operator | Operator batch, kg sold, and revenue aggregations |
| `/api/orders` | Buyer (`user`) | Create pre-order, list own orders, lookup by `tranId`, rate delivered order |
| `/api/payments` (`/api/payment`) | Buyer `GET /my` / Gateway `POST` | Payment history & atomic SSLCommerz `/success`, `/fail`, `/cancel` callbacks |
| `/api/users` | Authenticated | `GET /me` and `PATCH /profile` |
| `/api/admin` | Admin | Platform analytics, user verification, batches, and payments |
| `/api/ai` | Buyer / Verified Operator | Rate-limited Gemini Harvest Assistant & Batch Description Writer |
