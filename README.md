# Lotte Mart E-Commerce & Multi-Branch ERP Platform

A full-stack retail e-commerce and multi-branch ERP web application built with **React 19, TypeScript (frontend), Node.js, Express, MongoDB, Redis, BullMQ, and Socket.io**.

---

## Problem Statement

Multi-branch supermarket retail requires synchronizing customer-facing shopping experiences (branch-aware catalog, flash deals, coupons, real-time collaborative carts, order tracking) with back-office ERP operations (supplier imports, batch-level inventory movements, role-based staff permissions, and reliable asynchronous notifications). This project models both storefronts and branch ERP workflows in a unified full-stack architecture.

---

## Key Features

### Customer Storefront (`fontend/`)
- **Branch-Aware Catalog & Search:** Locale-aware SEO product URLs, category filtering, price history & price watch, product comparison, and smart search.
- **Checkout, Payments & Promotions:** Coupon engine, flash deals, loyalty points, membership tiers, idempotency-guarded order placement, and order tracking.
- **Real-Time Shared Family Cart:** Multi-user collaborative cart synchronization powered by **Socket.io** (`backend/services/familyCartSocket.js`).
- **Smart Shopping & Recipe Recommendations:** AI-assisted recipe-to-ingredient matching powered by **OpenRouter LLM API** (Llama 3.3 primary with Gemini fallback) and canonical ingredient mapping.
- **Authentication & Account Security:** Email/OTP verification, JWT access & refresh token rotation, **Google OAuth2**, and **Facebook OAuth2**.
- **Bilingual UI:** Vietnamese and English localization with `react-i18next`.

### Admin & Multi-Branch ERP (`backend/` + `fontend/src/admin/`)
- **ERP Inventory Lifecycle:** Multi-branch inventory tracking across `Branch`, `BranchProduct`, `InventoryBatch`, `ImportOrder`, `ImportReceipt`, `StockMovement`, and `Supplier` models (41 Mongoose models total).
- **Custom RBAC:** Fine-grained `Role` and `Permission` management with admin route guards (`AdminRolesPermissions.tsx`).
- **Marketing & Support Operations:** Popup ads, hot deals, event management, return requests, and support tickets.
- **Resilient Async Processing:** **Redis (`ioredis`)** caching and **BullMQ** job queues with Dead Letter Queue (DLQ) for order email delivery (`backend/services/queueService.js`).

---

## Architecture Overview

```text
┌──────────────────────────────────────────────────────────┐
│  React 19 + TypeScript + Redux Toolkit + Tailwind CSS 4  │
│  (Vite SPA · Storefront · Admin ERP · Socket.io Client)  │
└───────────────────────────┬──────────────────────────────┘
                            │ REST API (HTTPS) + WebSocket
┌───────────────────────────▼──────────────────────────────┐
│            Node.js + Express 4 REST & Socket.io          │
│  • JWT + Refresh Tokens + Google & Facebook OAuth2       │
│  • Custom Role/Permission RBAC & Rate Limiting           │
│  • OpenRouter LLM Client (Llama 3.3 / Gemini fallback)   │
└──────┬────────────────────┬──────────────────────┬───────┘
       │                    │                      │
┌──────▼──────┐     ┌───────▼────────┐     ┌───────▼───────┐
│   MongoDB   │     │     Redis      │     │    BullMQ     │
│ (41 Models) │     │ (API Caching)  │     │ (Email + DLQ) │
└─────────────┘     └────────────────┘     └───────────────┘
```

---

## Tech Stack

| Layer | Technologies (verified in source) |
|---|---|
| **Frontend** | React 19, TypeScript, Redux Toolkit, React Router 7, Tailwind CSS 4, Vite, `socket.io-client`, `react-i18next`, `react-hook-form`, React Leaflet |
| **Backend** | Node.js (ESM), Express 4 (JavaScript), Mongoose 8, Socket.io 4, Swagger UI Express |
| **Data & Queue** | MongoDB, Redis (`ioredis`), BullMQ (with Dead Letter Queue) |
| **Auth & Security** | JWT (`jsonwebtoken` + refresh tokens), `google-auth-library`, `passport-facebook`, custom Role/Permission RBAC, `express-rate-limit`, `express-mongo-sanitize` |
| **AI Integration** | OpenRouter API (`meta-llama/llama-3.3-70b-instruct:free` default, Google Gemini models as fallback) |

---

## Project Structure

```text
lotte-mart-erp-commerce/
├── backend/
│   ├── config/          # MongoDB, CORS, Passport Facebook, Swagger config
│   ├── controllers/     # Auth, orders, checkout, branch inventory, RBAC, promotions, support
│   ├── middlewares/     # JWT auth, cacheMiddleware, rateLimiters, maintenanceGuard
│   ├── models/          # 41 Mongoose schemas (Branch, InventoryBatch, Order, Role, Permission, ...)
│   ├── routes/          # Express REST route definitions
│   ├── services/        # redisService, queueService (BullMQ + DLQ), familyCartSocket, orderEmailService
│   ├── tests/           # Node built-in test runner integration specs
│   └── utils/           # jwt.js, aiClient.js
├── fontend/
│   └── src/
│       ├── admin/       # ERP admin pages, guards, and Redux slices
│       ├── components/  # Reusable UI components
│       ├── i18n/        # Vietnamese & English translations
│       ├── pages/       # Storefront, SharedFamilyCart, SmartShopping, Checkout
│       └── slices/      # Redux Toolkit state slices
└── .github/workflows/   # CI workflow (backend syntax check + frontend TypeScript & Vite build)
```

---

## Getting Started

### Prerequisites
- Node.js 20+ (tested with Node 22 in CI)
- MongoDB (local instance or MongoDB Atlas)
- Redis (optional — caching and BullMQ email queue degrade gracefully when Redis is offline)

### 1. Configure Environment Variables
Copy the example templates and provide your own local/development credentials (never commit `.env` files):

```bash
cp backend/.env.example backend/.env
cp fontend/.env.example fontend/.env
```

### 2. Run the Backend
```bash
cd backend
npm install
npm run dev
```

### 3. Run the Frontend
```bash
cd fontend
npm install
npm run dev
```

### 4. Integration Tests
With the backend server running on `http://localhost:3001`:
```bash
cd backend
npm test
```

---

## Preview

![Lotte Mart Platform Preview](./lotte_mart.png)

---

## My Role

- **Full-Stack Developer (Sole Git Author — 100% of repository commits):** Designed and implemented the 41-model MongoDB schema, multi-branch ERP inventory lifecycle, JWT/OAuth2 authentication, custom RBAC, Redis caching, BullMQ async email queue, Socket.io real-time shared family cart, OpenRouter recipe assistant, and the React 19 + TypeScript storefront and admin dashboard.
