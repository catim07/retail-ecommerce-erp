# Retail E-Commerce & Multi-Branch ERP Platform

[![CI](https://github.com/catim07/retail-ecommerce-erp/actions/workflows/ci.yml/badge.svg)](https://github.com/catim07/retail-ecommerce-erp/actions/workflows/ci.yml)

> **Educational project, not affiliated with any retail brand.**

A full-stack retail e-commerce and multi-branch ERP web application built with **React 19, TypeScript (frontend), Node.js, Express, MongoDB, Redis, BullMQ, and Socket.io**.

---

## Table of Contents

- [Problem Statement](#problem-statement)
- [Key Features](#key-features)
- [Architecture Overview](#architecture-overview)
- [Tech Stack](#tech-stack)
- [Project Structure](#project-structure)
- [Screenshots](#screenshots)
- [Getting Started](#getting-started)
- [My Role](#my-role)

---

## Problem Statement

Multi-branch supermarket retail requires synchronizing customer-facing shopping experiences (branch-aware catalog, flash deals, coupons, real-time collaborative carts, order tracking) with back-office ERP operations (supplier imports, batch-level inventory movements, role-based staff permissions, and reliable asynchronous processing). This project models both storefronts and branch ERP workflows in a unified full-stack architecture.

---

## Key Features

### Customer Storefront (`fontend/`)
- **Branch-Aware Catalog & Search:** Locale-aware SEO product URLs, category filtering, price history & price watch, product comparison, and smart search.
- **Checkout, Payments & Promotions:** Coupon engine, flash deals, loyalty points, membership tiers, idempotency-guarded order placement, and order tracking.
- **Real-Time Shared Family Cart:** Multi-user collaborative cart synchronization powered by **Socket.io** (`backend/services/familyCartSocket.js`).
- **AI-Assisted Shopping & Q&A (OpenRouter LLM):**
  - **Smart Recipe Generation & Enrichment** (`backend/services/aiService.js`, `backend/controllers/recipeController.js`): Generates structured JSON recipes and enriches nutrition/ingredients with schema validation and local rule-based fallback.
  - **Product Q&A Assistant** (`backend/services/qaAiService.js`, `backend/controllers/productController.js`): Generates grounded answers for customer product questions with heuristic fallback.
  - **Content Summarization** (`backend/services/aiSummaryService.js`): Summarizes structured product/review content via `backend/utils/aiClient.js`.
  - **Multi-Model Fallback Chain** (`backend/utils/aiClient.js`): Defaults to `meta-llama/llama-3.3-70b-instruct:free` with automatic fallback across free OpenRouter models (including Google Gemini and Qwen models) and DB-configurable active models (`AdminSetting`).
- **Authentication & Account Security:** Email/OTP verification, JWT access & refresh token rotation, **Google OAuth2**, and **Facebook OAuth2**.
- **Multilingual UI:** Vietnamese, English, and Japanese localization with `react-i18next` (`vi`, `en`, `ja`).

### Admin & Multi-Branch ERP (`backend/` + `fontend/src/admin/`)
- **ERP Inventory Lifecycle:** Multi-branch inventory tracking across `Branch`, `BranchProduct`, `InventoryBatch`, `ImportOrder`, `ImportReceipt`, `StockMovement`, and `Supplier` models (41 Mongoose models total).
- **Custom RBAC:** Fine-grained `Role` and `Permission` management with admin route guards (`AdminRolesPermissions.tsx`).
- **Marketing & Support Operations:** Popup ads, hot deals, event management, return requests, and support tickets.
- **Resilient Async Processing (`backend/services/queueService.js`):**
  - **Redis (`ioredis`)** caching and **BullMQ** queues for three workloads: `NotificationQueue` (concurrency 5), `AuditQueue` (concurrency 3), and `EmailQueue` (concurrency 2), each configured with 3 retries and exponential backoff.
  - **Dead Letter Queue (`DeadLetterQueue`)** for permanently failed jobs, inspectable via admin route (`getFailedJobs` in `backend/routes/admin.js`).
  - **Graceful Degradation:** Automatically falls back to in-memory job execution and in-memory DLQ tracking when Redis is unavailable.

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
│  • OpenRouter LLM Client (Multi-Model Fallback Chain)    │
└──────┬────────────────────┬──────────────────────┬───────┘
       │                    │                      │
┌──────▼──────┐     ┌───────▼────────┐     ┌───────▼──────────────────┐
│   MongoDB   │     │     Redis      │     │         BullMQ           │
│ (41 Models) │     │ (API Caching)  │     │ (Notification/Audit/     │
│             │     │                │     │  Email Queues + DLQ)     │
└─────────────┘     └────────────────┘     └──────────────────────────┘
```

---

## Tech Stack

| Layer | Technologies (verified in source) |
|---|---|
| **Frontend** | React 19, TypeScript, Redux Toolkit, React Router 7, Tailwind CSS 4, Vite, `socket.io-client`, `react-i18next`, `react-hook-form`, React Leaflet |
| **Backend** | Node.js (ESM), Express 4 (JavaScript), Mongoose 8, Socket.io 4, Swagger UI Express |
| **Data & Queue** | MongoDB, Redis (`ioredis`), BullMQ (`NotificationQueue`, `AuditQueue`, `EmailQueue`, `DeadLetterQueue`) |
| **Auth & Security** | JWT (`jsonwebtoken` + refresh tokens), `google-auth-library`, `passport-facebook`, custom Role/Permission RBAC, `express-rate-limit`, `express-mongo-sanitize` |
| **AI Integration** | OpenRouter API (`meta-llama/llama-3.3-70b-instruct:free` default with multi-model fallback chain and rule-based/heuristic fallbacks) |

---

## Project Structure

```text
retail-ecommerce-erp/
├── backend/
│   ├── config/          # MongoDB, CORS, Passport Facebook, Swagger config
│   ├── controllers/     # Auth, orders, checkout, branch inventory, RBAC, promotions, support
│   ├── middlewares/     # JWT auth, cacheMiddleware, rateLimiters, maintenanceGuard
│   ├── models/          # 41 Mongoose schemas (Branch, InventoryBatch, Order, Role, Permission, ...)
│   ├── routes/          # Express REST route definitions
│   ├── services/        # redisService, queueService (BullMQ + DLQ), familyCartSocket, aiService, qaAiService, aiSummaryService
│   ├── tests/           # Node built-in test runner integration specs
│   └── utils/           # jwt.js, aiClient.js, auditLogger.js
├── fontend/
│   └── src/
│       ├── admin/       # ERP admin pages, guards, and Redux slices
│       ├── components/  # Reusable UI components
│       ├── i18n/        # Vietnamese, English, and Japanese translations
│       ├── pages/       # Storefront, SharedFamilyCart, SmartShopping, Checkout
│       └── slices/      # Redux Toolkit state slices
├── docs/screenshots/    # Application screenshots captured with sample data
└── .github/workflows/   # CI workflow (backend syntax check + frontend TypeScript & Vite build)
```

---

## Screenshots

Captured from the application running locally with sample data (no personal data):

### Storefront Home
![Storefront Home](./docs/screenshots/storefront-home.png)

### Branch-Aware Product Catalog
![Product Catalog](./docs/screenshots/product-catalog.png)

### Admin ERP Portal
![Admin ERP Portal](./docs/screenshots/admin-portal.png)

---

## Getting Started

### Prerequisites
- Node.js 20+ (tested with Node 22 in CI)
- MongoDB (local instance or MongoDB Atlas)
- Redis (optional — caching and BullMQ queues degrade gracefully to in-memory mode when Redis is offline)

### 1. Clone the Repository
```bash
git clone https://github.com/catim07/retail-ecommerce-erp.git
cd retail-ecommerce-erp
```

### 2. Configure Environment Variables
Copy the example templates and provide your own local/development credentials (never commit `.env` files):

```bash
cp backend/.env.example backend/.env
cp fontend/.env.example fontend/.env
```

### 3. Run the Backend
```bash
cd backend
npm install
npm run dev
```

### 4. Run the Frontend
```bash
cd fontend
npm install
npm run dev
```

### 5. Integration Tests
With the backend server running on `http://localhost:3001`:
```bash
cd backend
npm test
```

---

## My Role

- **Full-Stack Developer (Sole Git Author — 25/25 repository commits):** Designed and implemented the 41-model MongoDB schema, multi-branch ERP inventory lifecycle, JWT/OAuth2 authentication, custom RBAC, Redis caching, BullMQ async queues (`NotificationQueue`, `AuditQueue`, `EmailQueue`, `DeadLetterQueue`), Socket.io real-time shared family cart, OpenRouter AI recipe/Q&A/summary services, and the React 19 + TypeScript storefront and admin dashboard.
