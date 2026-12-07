# Bexxchange Financial Security Audit Report (Phase 1)

## Audit Scope
Audited the end-to-end payment, escrow, payout, refund, PIN, webhook, and concurrency infrastructure across:
- `server.ts`
- `src/lib/escrowCore.ts`
- `src/lib/firestoreGateway.ts`
- `src/lib/securityStore.ts`
- `src/lib/escrowApi.ts`
- `src/components/EscrowCheckoutSheet.tsx`
- `src/App.tsx` (escrow call sites only; no UI redesign or architecture refactor)
- `firestore.rules` & `DRAFT_firestore.rules`

---

## 1. Vulnerabilities Discovered & Remediated

### 1.1 Client-Trusted Checkout Pricing & Seller Identity (CRITICAL)
- **Vulnerability**: `POST /api/escrow/checkout` previously computed `calculateEscrowAmounts` directly from client-supplied `itemPrice`, `deliveryFee`, and `sellerId` without querying Firestore, allowing attackers to pay ₦1 for expensive inventory or route orders to arbitrary `sellerId`s.
- **Remediation**: `POST /api/escrow/checkout` now authoritatively fetches `listings/{listingId}` via `FirestoreGateway`, enforces `listing.status === 'verified'`, blocks self-purchase (`listing.sellerId === caller.uid`), enforces `listing.allowLocalDelivery`, and derives `price`, `deliveryFee`, and `sellerId` solely from the stored listing document.

### 1.2 Missing `checkoutToken` Fallback & One-Naira Underpayment Tolerance (CRITICAL)
- **Vulnerability**: `POST /api/escrow/verify-payment` previously fell back to client-provided `expectedTotal` when `checkoutToken` was omitted, skipped amount verification if `expectedTotal` was `NaN`, defaulted missing Paystack currency to `'NGN'`, and allowed a 1-naira underpayment tolerance (`paidNaira + 1 < requiredNaira`).
- **Remediation**:
  - Removed the `expectedTotal` fallback; a sealed, unexpired `checkoutToken` matching `reference` and `caller.uid` is mandatory.
  - Removed the 1-naira underpayment tolerance; Paystack verification and webhook fallback now require `Math.round(amountKobo) >= Math.round(totalCharge * 100)`.
  - Removed the `'NGN'` default; currency must explicitly equal `'NGN'`.
  - Validated `metadata.buyerId`, `metadata.orderId`, and `metadata.listingId` against the sealed session when returned by Paystack.
  - Re-checked live `listings/{listingId}` eligibility (`status === 'verified'`, unchanged price/seller) and committed `listings` + `orders` + `escrowPins` atomically with `expectedUpdateTime` / `exists: false` preconditions.

### 1.3 Client-Controlled Payout Amount, Recipient Code, and PIN Hash / Dispute Bypass (CRITICAL)
- **Vulnerability**: `POST /api/escrow/release` accepted `expectedPinHash`, `netSellerPayout`, `recipientCode`, and `bypassPinForDispute` directly from the HTTP request body without verifying Firestore state. An admin token (or compromised request) could pass a self-chosen `recipientCode`, inflate `netSellerPayout`, supply a known `expectedPinHash`, or bypass the 6-digit buyer PIN by setting `bypassPinForDispute: true` on non-disputed, non-overdue orders. Similarly, `POST /api/escrow/refund` trusted client `paymentReference` and `paymentProvider`.
- **Remediation**:
  - `POST /api/escrow/release` and `POST /api/escrow/refund` authoritatively read `orders/{orderId}` and `sellerPayouts/{order.sellerId}` from Firestore and ignore client-supplied financial/recipient/PIN-hash fields.
  - Server recomputes `calculateEscrowAmounts` and verifies `order.netSellerPayout` integrity before releasing funds.
  - Validates `sellerPayouts/{sellerId}` ownership (`uid === order.sellerId`), valid `RCP_*` recipient format, and blocks `RCP_TEST_*` recipients when live `PAYSTACK_SECRET_KEY` is configured.
  - `bypassPinForDispute: true` is rejected (`403`) unless Firestore confirms `order.escrowStatus === 'disputed'` or `getEscrowOverdueInfo(order).isOverdue === true`.
  - Both `/release` and `/refund` atomically delete `escrowPins/{orderId}` upon settlement to invalidate the PIN.

### 1.4 Pre-Payment Handoff PIN & Hash Exposure (HIGH)
- **Vulnerability**: `POST /api/escrow/checkout` returned plaintext `handoffPin` and `handoffPinHash` before payment cleared, and `POST /api/escrow/verify-payment` returned `handoffPinHash` to the client.
- **Remediation**: Removed `handoffPin` and `handoffPinHash` from `/checkout` responses (kept sealed inside encrypted `checkoutToken` until payment verifies) and removed `handoffPinHash` from `/verify-payment` responses.

### 1.5 Non-Atomic Redis Operations & Silent Fail-Open Memory Fallback (CRITICAL)
- **Vulnerability**:
  - `RedisSecurityStore` silently swallowed Redis errors and degraded to local `this.fallback` memory (`InMemorySecurityStore`), disabling cross-instance brute-force lockouts, rate limits, and reference-claim uniqueness in multi-instance deployments.
  - `consumeRateLimit` used separate `INCR`, `TTL`, and `PEXPIRE` commands (TTL loss race on crash).
  - `recordPinFailure` used a non-atomic `GET` + `SET` read-modify-write cycle, allowing concurrent brute-force requests to overwrite each other's failure counts (`TOCTOU`).
  - `parseRespReply` lacked support for RESP2 arrays (`*`), making Redis Lua `EVAL` unusable.
- **Remediation**:
  - Implemented full recursive RESP2 parsing (`parseRespReplyAt`) supporting `*` arrays.
  - Replaced rate limits, PIN failure tracking (`count:lockedUntilMs`), payment-reference claims (`SET NX` + metadata check), and lock release (compare-and-delete Lua) with atomic single-round-trip Lua `EVAL` / `SET PX NX` commands.
  - Removed silent local memory degradation in `RedisSecurityStore`; Redis failures now raise `SecurityStoreUnavailableError` (`503 Service Unavailable`, fail-closed).

### 1.6 Missing Distributed Locking & Settlement Reconciliation (HIGH)
- **Vulnerability**: Concurrent verification, payout release, refund, or stage transitions on the same order lacked distributed mutual exclusion, and Paystack transfers could be re-invoked if Firestore writes failed transiently after the transfer succeeded.
- **Remediation**:
  - Added distributed operation locks (`checkout:{uid}:{key}`, `verify:{reference}`, `order:{orderId}`) via `acquireOperationLock` / `releaseOperationLock`.
  - Added durable `CheckoutIdempotencyRecord` caching and `PayoutSettlementRecord` / refund reconciliation checks before calling Paystack `/transfer` or `/refund`.
  - Added `POST /api/escrow/transition` for server-enforced state machine transitions (`ready_for_pickup`, `out_for_delivery`, `handoff_confirmed`, `disputed`).

### 1.7 Permissive Firestore Rules Around Escrow Settlement & Terminal Orders (HIGH)
- **Vulnerability**:
  - `listings` Actions 4 & 5 previously allowed buyers or sellers to flip `reserved` listings directly to `sold` or `verified`.
  - `orders` admin `update` allowed arbitrary stage reversals (including mutating `released` / `refunded` orders) and `allow delete` permitted deleting orders.
  - `escrowPins` lacked strict 6-digit regex enforcement and blocked `delete` even for admin settlement invalidation.
- **Remediation**:
  - Restricted `listings` `reserved -> sold` and `reserved -> verified` to `isAdmin()`.
  - Enforced `isValidAdminEscrowTransition()` and terminal locks (`!(existing().status in ['completed', 'cancelled']) && !(existing().escrowStatus in ['released', 'refunded'])`) on `orders` `update`, set `orders` `allow delete: if false`, required `hmac_v1` hash on `orders` `create`, enforced `^[0-9]{6}$` on `escrowPins.pin`, and permitted `escrowPins` `delete` only for `isAdmin()`. Deployed updated rules via `DeployRules`.

---

## 2. Files Changed
- `src/lib/escrowCore.ts` — Added `TERMINAL_ESCROW_STATUSES`, `ACTIVE_ESCROW_STATUSES`, `EscrowTransitionActor`, and `validateEscrowTransition`.
- `src/lib/firestoreGateway.ts` — New authoritative Firestore REST gateway with optimistic concurrency (`updateTime` / `exists: false`), server timestamps, and `InMemoryFirestoreGateway` test implementation.
- `src/lib/securityStore.ts` — Atomic Redis Lua scripts, full RESP2 parser, `SecurityStoreUnavailableError` fail-closed behavior, checkout idempotency & payout reconciliation stores.
- `server.ts` — Hardened `/checkout`, `/verify-payment`, `/transition`, `/release`, `/refund`, `/webhook` with server-authoritative reads, atomic commits, strict NGN/kobo checks, distributed locks, and fail-closed Redis/production checks.
- `firestore.rules` & `DRAFT_firestore.rules` — Enforced escrow state machine, admin-only listing settlement, terminal order immutability, `hmac_v1` PIN hash requirement, 6-digit PIN regex, and admin PIN deletion on settlement.
- `src/lib/escrowApi.ts` — Updated response/request types, removed pre-payment PIN/hash and client payout overrides, added `transitionEscrowOrder`.
- `src/components/EscrowCheckoutSheet.tsx` — Stored `fundedPin` only after `/verify-payment` returns and forwarded `alreadyCommitted`.
- `src/App.tsx` — Surgical callback updates routing `transitionEscrowOrder`, `releaseEscrowPayout`, and server-committed `/verify-payment` & `/refund` without duplicate client commits.
- `tests/escrow-security.test.ts` — Runtime regression suite covering all payment, PIN, payout, refund, webhook, concurrency, and Redis failure scenarios.

---

## 3. Remaining Risks & Intentionally Deferred Work

1. **Starter-Tier Firestore Execution Context (Remaining Architectural Risk)**:
   - Because Google-hosted Starter Tier projects lack GCP IAM permissions for `firebase-admin/firestore` service accounts, `HttpFirestoreGateway` authenticates Firestore REST calls using the verified caller's Firebase ID token (`firestore.rules` still governs write access).
   - While `server.ts` now guarantees atomic `commitWrites` and authoritative validation for all requests going through `/api/escrow/*`, a malicious verified buyer calling the Firebase client SDK directly could still attempt to construct an `orders` document with a valid-looking listing price, `status: 'reserved'`, and a syntactically valid 64-hex `hmac_v1:` placeholder string if they do not use the backend API (because Firestore Rules cannot verify server HMAC secrets or Paystack payment references).
   - **Mitigation Path**: Upgrade to a User-Owned Blaze GCP project with a service account running `firebase-admin/firestore` (or Secret Manager) so `orders` `create` and `listings` `reserved` transitions can be set to `allow create, update: if false;` for all client SDKs.
2. **Distributed `REDIS_URL` Deployment**:
   - In multi-instance production, `REDIS_URL` must be provisioned to use `RedisSecurityStore`; single-process `InMemorySecurityStore` is safe only for single-instance staging/dev.
3. **Paystack Transfer Webhook Reconciliation (`transfer.success` / `transfer.failed`)**:
   - Currently `/api/escrow/webhook` records `charge.success` and deduplicates all webhook events, while `/release` marks orders `released` upon Paystack `/transfer` acceptance (or OTP creation). Asynchronous transfer failure reversal (`transfer.failed` / `transfer.reversed`) is deferred to Phase 2 / async reconciliation worker.
4. **`App.tsx` Modular Refactor**:
   - Intentionally deferred to Phase 2 per mission constraints.
