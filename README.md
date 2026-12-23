# FitTogether — Smart Outfit Builder, Squad Styling & Fit Confidence Storefront

FitTogether is a full-stack fashion storefront built with Next.js 16 and PostgreSQL that solves three connected shopping problems: coordinating group outfits for events, previewing personalised looks with computer vision, and choosing the right garment size with transparent, rule-based confidence.

**Live Demo:** [https://myntra-bice.vercel.app](https://myntra-bice.vercel.app)

---

## Main Features

### 1. Squad Room, Talk to Squad Room & Squad Group Stylist (`/squad`, `/squad/[code]`)
- **Live Group Coordination**: Host creates an event room with an occasion, colour palette, and QR/code invite; family and friends join from their own devices with 4-second live sync.
- **Strict Per-Member Privacy**: Each member's sizes, measurements, and private fit details stay hidden from every other participant.
- **Rule-Based Group Harmony Score (0–100)**: Scores palette alignment (35), internal colour coordination (25), outfit completeness (20), and variety/clash avoidance (20), with actionable swap tips.
- **Talk to Squad Room (Host Voice & Text Commands)**: Multilingual command bar (Web Speech API + text input across English, Hinglish/Hindi, Tamil, Telugu, Kannada, Malayalam, Marathi, Bengali, Gujarati, and Punjabi) backed by `POST /api/squad/[code]/command`. Uses Zod-validated LLM intent parsing (`LLM_API_KEY`) sending only member names, roles, and slots (never sizes or personal data), while keeping all product lookups, stock, and saved sizes strictly server-side.
- **Squad Group Stylist (Coordination Chatbot)**: Rule-based group planning panel that asks up to 3 clarifying questions, proposes 2–3 distinct scored looks, performs 1-swap clash fixes, respects per-member opt-in/opt-out consent, shows each member only their own items/sizes/fit confidence, and falls back cleanly when live sync is paused.

### 2. FitVision AI (`/fitvision`)
- **Client-Side Pose Estimation**: Uses MediaPipe Pose in the browser to estimate relative body proportions from an optional full-body photo; photos are never stored on the server.
- **Personalised Outfit Generation**: Combines body proportions with audience, preferred fit, occasion, max budget, and colour preferences to generate 3 complete outfits from the live PostgreSQL catalogue.
- **Virtual Try-On Preview**: Previews selected garments on a built-in demo model using Hugging Face ZeroGPU (`HF_TOKEN`).

### Features

#### Fashion Catalog & Smart Filters
Browse the catalogue with server-side filtering and live search across all shoppable sections.
- **Filters**: Category, Occasion (Casual / Ethnic / Party / Office), Budget Range, and in-stock Size Availability
- **Search**: Fast keyword search with URL-synced filter state

#### Mix-and-Match Outfit Builder
Assemble complete 3-piece looks within budget using deterministic Lock & Remix combinations.
- **3-Slot Styling**: Pair Top + Bottom + Footwear/Accessory with live combined pricing
- **Save & Share**: Save outfits to your profile lookbook and generate revocable shareable links

#### Smart Size & Fit Confidence Advisor
Get transparent, rule-based size recommendations backed by garment measurements rather than guesswork.
- **Fit Profile**: Uses height, weight, and preferred fit (Slim / Regular / Relaxed)
- **Size & Confidence**: Recommends your size (S / M / L / XL or UK shoe size) with a Fit Confidence % before adding to cart

#### Cart, Mock Checkout & Fit-Feedback Loop
Complete end-to-end shopping with simulated delivery and sizing analytics.
- **Cart & Checkout**: Atomic cart additions, mock order placement, and stock updates
- **Post-Order Loop**: Submit Fit Feedback / Return Reasons to feed Store Insights (most-saved outfits and top sizing issues)

---

## Screenshots

### Featured: Squad Room, Group Stylist & FitVision AI

| Feature | Preview |
|---|---|
| Squad Room, Talk to Squad Room & Group Stylist | ![Squad Room and Group Stylist](docs/screenshots/squad-room-stylist.png) |
| FitVision AI | ![FitVision AI](docs/screenshots/fitvision-live.png) |

### Storefront Pages

| Page | Preview |
|---|---|
| Catalog & Filters | ![Catalog](docs/screenshots/catalog-live.png) |
| Outfit Builder | ![Builder](docs/screenshots/builder-live.png) |
| Size & Fit Advisor | ![Fit Advisor](docs/screenshots/fit-advisor-live.png) |
| Cart & Checkout | ![Cart & Checkout](docs/screenshots/cart-checkout-live.png) |
| Store Insights | ![Insights](docs/screenshots/insights-live.png) |
| Shared Look | ![Shared Look](docs/screenshots/shared-look-live.png) |

---

## Tech Stack

- **Framework**: Next.js 16 (App Router, Node.js runtime) + TypeScript (strict)
- **UI & State**: Tailwind CSS 4, Radix/shadcn-style primitives, Lucide icons, TanStack Query v5, Zod v4
- **Database & Auth**: PostgreSQL 16 + Prisma 7.10.1 (`@prisma/adapter-pg`), Better Auth 1.7.31 (cookie sessions, server-assigned `CUSTOMER` / `ADMIN` roles)
- **Vision & Speech**: MediaPipe Pose (client-side), Hugging Face ZeroGPU Virtual Try-On, Web Speech API (`SpeechRecognition`)
- **Testing**: Vitest 5 (unit + DB integration), Playwright 1.66 (desktop + 360px mobile E2E)

---

## Local Setup

1. **Install dependencies**
   ```bash
   npm install
   ```

2. **Configure environment**
   ```bash
   cp .env.example .env
   ```
   Set `DATABASE_URL`, `TEST_DATABASE_URL`, `BETTER_AUTH_SECRET` (at least 32 random characters), and optional demo account variables.
   - For **Talk to Squad Room**, set `LLM_API_KEY` (plus optional `LLM_BASE_URL` and `LLM_MODEL` for OpenAI-compatible providers such as Groq).
   - For **FitVision AI Virtual Try-On**, set `HF_TOKEN`.

3. **Start PostgreSQL & seed demo data**
   ```bash
   npm run db:up
   npx prisma migrate deploy
   npm run db:seed
   ```

4. **Run the development server**
   ```bash
   npm run dev
   ```
   Open `http://localhost:3000`.

---

## Demo Accounts

Created by `npm run db:seed` from `.env` (roles are assigned server-side):

| Role | Env Email Var | Env Password Var | Default Local Example |
|---|---|---|---|
| Customer | `DEMO_CUSTOMER_EMAIL` | `DEMO_CUSTOMER_PASSWORD` | `customer@fittogether.demo` / `CustomerDemo!2026` |
| Admin | `DEMO_ADMIN_EMAIL` | `DEMO_ADMIN_PASSWORD` | `admin@fittogether.demo` / `AdminDemo!2026` |

---

## Verification Commands

```bash
npm run typecheck         # prisma generate && tsc --noEmit
npm run lint              # eslint
npm run test:unit         # unit tests (fit, outfit, squad, stylist, command)
npm run test:integration  # DB flow tests (uses TEST_DATABASE_URL)
npm run build             # production build
npm run test:e2e          # Playwright desktop + 360px mobile journeys
```

---

## Known Limitations

- **Prototype fit model**: Ease values, reference profiles, and confidence scores are demonstration heuristics, not calibrated probabilities.
- **Scoped LLM usage**: Only **Talk to Squad Room** uses `LLM_API_KEY` to parse commands into JSON (receiving no sizes or personal data); **Squad Group Stylist**, **Harmony Score**, **Outfit Builder**, and **Fit Advisor** are purely rule-based.
- **Single-event Squad Rooms**: No multi-event rooms or external weather API integration; opt-out consent is stored in-memory on the server.
- **Mock commerce & rate limiting**: Checkout simulates delivery/feedback without payment gateways, and `src/lib/rate-limit.ts` uses an in-memory map for single-instance demos.

---

## Documentation

- [Product Specification](docs/spec.md)
- [API Contracts](docs/api.md)
- [Architecture & Engineering Decisions](docs/decisions.md)
- [3-Minute Demo Script](docs/demo.md)
