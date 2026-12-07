<div align="center">
  <img src="fontend/public/logo-mark.png" alt="LOTTE Mart Retail E-Commerce & ERP" width="96" height="96" />
  <h1>Retail E-Commerce & Multi-Branch ERP Platform</h1>
  <p>
    <strong>Full-stack multi-branch supermarket storefront, real-time delivery/shipper portal, and enterprise inventory ERP</strong><br/>
    React 19 · TypeScript · Tailwind CSS v4 · Node.js · Express · MongoDB · Redis · BullMQ · Socket.IO
  </p>

  <p>
    <a href="https://github.com/catim07/retail-ecommerce-erp/actions/workflows/ci.yml">
      <img src="https://github.com/catim07/retail-ecommerce-erp/actions/workflows/ci.yml/badge.svg" alt="CI Status" />
    </a>
    <img src="https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=white" alt="React 19" />
    <img src="https://img.shields.io/badge/TypeScript-5.9-3178C6?logo=typescript&logoColor=white" alt="TypeScript" />
    <img src="https://img.shields.io/badge/Node.js-Express-339933?logo=nodedotjs&logoColor=white" alt="Node.js" />
    <img src="https://img.shields.io/badge/MongoDB-Mongoose-47A248?logo=mongodb&logoColor=white" alt="MongoDB" />
    <img src="https://img.shields.io/badge/TailwindCSS-v4-06B6D4?logo=tailwindcss&logoColor=white" alt="Tailwind CSS v4" />
  </p>

  <sub><em>Educational & portfolio full-stack retail clone project — not affiliated with any commercial retail brand.</em></sub>
</div>

---

## Table of Contents

- [Overview](#overview)
- [Screenshots](#screenshots)
- [Key Features](#key-features)
- [Architecture Overview](#architecture-overview)
- [Security & Production Hardening](#security--production-hardening)
- [Tech Stack](#tech-stack)
- [Project Structure](#project-structure)
- [Getting Started](#getting-started)
- [Testing](#testing)

---

## Overview

A production-hardened, multi-branch retail e-commerce and ERP platform modeled after modern supermarket operations. It synchronizes real-time branch-level stock, FIFO inventory batches, promotional pricing, atomic checkout, COD/online payment lifecycles, and an end-to-end **Shipper / Delivery Portal** across customer storefronts and back-office management.

---

## Screenshots

> Captured directly from the live application at `1440×900` desktop viewport (also verified responsive at `390px` mobile).

### 1. Customer Storefront Home
![Storefront Home](docs/screenshots/storefront-home.png)

### 2. Branch-Aware Product Catalog & Comparison
![Branch-Aware Product Catalog](docs/screenshots/product-catalog.png)

### 3. Product Detail, Live Stock & Policies
![Product Detail](docs/screenshots/product-detail.png)

### 4. Authentication & Customer Onboarding
![Customer Login](docs/screenshots/auth-login.png)

### 5. Admin ERP & Shipper Delivery Portal
![Admin & Delivery Portal](docs/screenshots/admin-portal.png)

---

## Key Features

### Customer Storefront (`fontend/`)
- **Branch-Aware Catalog & Search**: Live stock per supermarket branch, category dropdown & sidebar filtering, sorting, product comparison, and multilingual UI (`vi`, `en`, `ja`).
- **Cart, Vouchers & Atomic Checkout**: Server-authoritative pricing, coupon/voucher deduplication, shipping distance calculation, idempotency protection, and COD/online payment flows.
- **Real-Time Shared Family Cart (`Socket.IO`)**: JWT-authenticated collaborative family rooms with live item sync, quantity voting, budget tracking, and checkout approval.
- **Order Tracking & Returns**: Real-time delivery stage tracking (`READY_FOR_PICKUP` → `ASSIGNED` → `PICKED_UP` → `OUT_FOR_DELIVERY` → `DELIVERED`), PDF invoice export, and return requests.
- **Smart Shopping & Loyalty**: Recipe-based grocery recommendations, price watch alerts, gamification rewards, and loyalty points wallet.

### Shipper / Delivery Workflow (`/shipper`, `/delivery`, `/admin/orders`)
- **Dedicated Shipper Role (`role_id: 6`)**: Fine-grained RBAC (`delivery.read`, `delivery.write`, `orders.read`) with automatic redirect to the Delivery Portal and locked branch filtering.
- **Atomic Order Claiming**: Conditional `findOneAndUpdate` prevents concurrent double-claiming of `READY_FOR_PICKUP` orders across shippers.
- **Strict State Machine & COD Reconciliation**: Enforces step-by-step transitions (`ASSIGNED → PICKED_UP → OUT_FOR_DELIVERY → DELIVERED | FAILED_DELIVERY → OUT_FOR_DELIVERY | RETURNED`), mandatory failure reasons (`>= 5` chars), COD collection timestamps, and automatic loyalty point awards on COD delivery.

### Admin & Multi-Branch ERP (`backend/` + `fontend/src/admin/`)
- **FIFO Inventory & Purchasing**: Purchase orders, import receipts, batch expiry tracking, stock movements (`movement_type`), and idempotent stock/coupon rollback on cancellation or return.
- **Custom RBAC & Audit Logs**: Dynamic role-permission enforcement (`super_admin`, `admin`, `manager`, `staff`, `shipper`) across every admin API and UI route.
- **Resilient Background Jobs**: BullMQ/Redis queues with graceful in-memory fallback, payment timeout scheduler, reconciliation, and automated backups.

---

## Architecture Overview

```text
┌──────────────────────────────────────────────────────────────────────┐
│                   React 19 + TypeScript + Vite SPA                   │
│   Storefront  │  Family Cart (Socket.IO)  │  Admin ERP & Shipper UI  │
└─────────────────────────────────┬────────────────────────────────────┘
                                  │ REST (/api/*) + JWT Socket.IO
┌─────────────────────────────────▼────────────────────────────────────┐
│                Node.js + Express + Socket.IO API Server              │
│   Auth/RBAC  │  Atomic Inventory  │  Orders/Shipper  │  Promotions   │
└──────────────┬───────────────────────────────────────┬───────────────┘
               │                                       │
┌──────────────▼──────────────┐          ┌─────────────▼───────────────┐
│     MongoDB + Mongoose      │          │      Redis + BullMQ         │
│  41+ Models & Transactions  │          │  Locks, Queues & Schedulers │
└─────────────────────────────┘          └─────────────────────────────┘
```

---

## Security & Production Hardening

- **Atomic Inventory & Anti-Tampering**: Conditional `$gte`/`$inc` stock & FIFO batch deductions, strict positive-integer quantity validation, server-side price/voucher resolution, and deterministic lock ordering.
- **Payment & Financial Integrity**: Server-verified order ownership & totals, fail-closed `crypto.timingSafeEqual` bank webhook verification, production sandbox lockouts, COD timeout protection, and paid-only wallet refunds.
- **RBAC, IDOR & Injection Defense**: Dynamic `Role`-based permission resolution, isolated `family_cart:*` Socket.IO namespaces with JWT auth, allowlisted file serving with magic-byte + path-traversal checks, HTML-escaped invoice rendering (XSS defense), and ReDoS-safe regex escaping.

---

## Tech Stack

| Layer | Technologies |
| --- | --- |
| **Frontend** | React 19, TypeScript, Vite 7, Tailwind CSS v4, Redux Toolkit, React Router 7, i18next, Leaflet, Recharts |
| **Backend** | Node.js (ESM), Express 4, Mongoose 8, Socket.IO 4, Zod 4, Multer, Winston |
| **Data & Queue** | MongoDB, Redis (`ioredis`), BullMQ, `node-cron` |
| **Auth & Security** | JWT (access + refresh rotation), bcryptjs, Google OAuth, Passport Facebook, Helmet, Rate Limiter |
| **Testing** | Node.js built-in test runner (`node:test`), TypeScript strict build (`tsc -b`) |

---

## Project Structure

```text
├── backend/              # Express API, Mongoose models, services, RBAC & tests
├── fontend/              # React 19 + TypeScript storefront, Admin ERP & Shipper UI
├── docs/screenshots/     # 1440px UI showcase captures
└── vercel.json           # Frontend SPA deployment configuration
```

---

## Getting Started

1. **Install dependencies**
   ```bash
   cd backend && npm install
   cd ../fontend && npm install
   ```
2. **Configure environment variables**
   - Copy `backend/.env.example` to `backend/.env` and configure `MONGODB_URI`, `JWT_SECRET`, `PAYMENT_WEBHOOK_TOKEN`, and optional OAuth/Redis/SMTP keys.
3. **Run development servers**
   ```bash
   # Terminal 1 — Backend API (port 3001)
   cd backend && npm run dev

   # Terminal 2 — Frontend Vite SPA (port 5173)
   cd fontend && npm run dev
   ```

---

## Testing

```bash
# Backend API & security regression tests (requires running backend on :3001)
cd backend && npm test

# Backend RBAC & inventory hardening unit tests
cd backend && node --test --test-force-exit tests/commerceHardening.test.js

# Frontend TypeScript & Vite production build
cd fontend && npm run build
```

