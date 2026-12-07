# Bexxchange Escrow State Machine & Transaction Lifecycle

## 1. End-to-End Transaction Lifecycle

Every escrow order passes through a strictly bounded lifecycle coordinated across the Express backend (`server.ts`), Firestore (`listings`, `orders`, `escrowPins`, `sellerPayouts`), Paystack APIs, and the distributed security state store (`src/lib/securityStore.ts`).

| Stage | Endpoint / Action | Authorized Actor | Key Preconditions & Database Effect |
| :--- | :--- | :--- | :--- |
| 1. Seller Bank Verification | `POST /api/escrow/resolve-account` + `sellerPayouts/{uid}` | Verified student seller | NUBAN resolved via Paystack `/bank/resolve` + `/transferrecipient` (`RCP_*`); listing cannot be approved to `verified` in Firestore unless `sellerPayouts/{sellerId}` exists. |
| 2. Checkout Initiation | `POST /api/escrow/checkout` | Verified buyer (`caller.uid !== sellerId`) | Reads authoritative `listings/{listingId}` (`status == 'verified'`), computes Naira fees server-side (`calculateEscrowAmounts`), generates `orderId`, `paymentReference`, 6-digit PIN + `hmac_v1` hash, seals AES-256-GCM `checkoutToken`. **Does not return PIN or PIN hash.** Supports `idempotencyKey`. |
| 3. Paystack Payment | Buyer redirects to Paystack `authorizationUrl` (or selects Test Escrow rail in staging) | Buyer | Paystack charges exact `totalCharge * 100` kobo (`currency: 'NGN'`) with `metadata` (`orderId`, `listingId`, `buyerId`, `sellerId`). |
| 4. Webhook Ingestion (Optional Async) | `POST /api/escrow/webhook` | Paystack (HMAC-SHA512 raw body) | Validates `x-paystack-signature` with timing-safe equality, requires `NGN` & positive kobo on `charge.success`, records atomic deduplicated delivery (`recordWebhookDeliveryOnce`) and stores `WebhookEventRecord`. |
| 5. Payment Verification & Escrow Funding | `POST /api/escrow/verify-payment` | Verified buyer matching `session.buyerId` | Verifies AES-256-GCM `checkoutToken`, acquires distributed lock `verify:{reference}`, atomically claims `reference` (`claimPaymentReference`), validates Paystack `/transaction/verify` (or verified webhook record) for exact `NGN` kobo amount and metadata, checks listing `status == 'verified'`, and atomically commits `listings -> reserved`, `orders -> funded` (create), `escrowPins/{orderId}` (create). Returns 6-digit `handoffPin` (never `handoffPinHash`). |
| 6. Hub Readiness / Dispatch | `POST /api/escrow/transition` (`ready_for_pickup` / `out_for_delivery`) | Verified campus admin | Acquires `order:{orderId}` lock, validates transition against `fulfillmentMethod`, commits `orders.escrowStatus` with `expectedUpdateTime` optimistic lock. |
| 7. Local Delivery Handoff Confirmation | `POST /api/escrow/transition` (`handoff_confirmed`) | Buyer (`order.buyerId`) | Valid only from `out_for_delivery`; records physical receipt (`handoff_confirmed`). Does **not** release funds. |
| 8. Dispute Freeze | `POST /api/escrow/transition` (`disputed`) | Buyer or Admin | Valid from active states (`funded`, `ready_for_pickup`, `out_for_delivery`, `handoff_confirmed`); freezes payout and records `disputeReason` + `disputeNotes`. |
| 9a. Refund Settlement | `POST /api/escrow/refund` | Verified campus admin | Acquires `order:{orderId}` lock, validates non-released state, checks/records `getRefundRecord`/`setRefundRecord`, invokes Paystack `/refund` using authoritative `order.paymentReference`, atomically commits `orders -> refunded/cancelled`, `listings -> verified` (`buyerId = ''`), and deletes `escrowPins/{orderId}`. |
| 9b. PIN Verification, Escrow Release & Seller Payout | `POST /api/escrow/release` | Verified campus admin | Acquires `order:{orderId}` lock, validates order financials & authoritative `sellerPayouts/{sellerId}` recipient (`RCP_*`), enforces atomic Redis 5-attempt lockout on `enteredPin` against `order.handoffPinHash` (unless `bypassPinForDispute: true` AND server verifies `disputed` or `isOverdue`), reconciles `getPayoutRecord`/`setPayoutRecord`, calls Paystack `/transfer` with deterministic `trf_{orderId}`, atomically commits `orders -> released/completed`, `listings -> sold`, and deletes `escrowPins/{orderId}`. |

---

## 2. State Diagram

```
                 +------------------+
                 | awaiting_payment | (sealed checkoutToken only; no Firestore order yet)
                 +--------+---------+
                          |
                          | verify-payment (Buyer, exact NGN kobo, atomic claim + commitWrites)
                          v
                    +-----+------+
       +------------+   funded   +------------+
       |            +-----+------+            |
       | hub_pickup       |                   | local_delivery
       | (Admin)          |                   | (Admin)
       v                  |                   v
+------+-----------+      |          +--------+---------+
| ready_for_pickup |      |          | out_for_delivery |
+------+-----------+      |          +--------+---------+
       |                  |                   |
       |                  |                   | (Buyer: physical receipt)
       |                  |                   v
       |                  |          +--------+----------+
       |                  |          | handoff_confirmed |
       |                  |          +--------+----------+
       |                  |                   |
       +------------------+-------------------+
                          | (Buyer or Admin freeze before settlement)
                          v
                    +-----+------+
                    |  disputed  |
                    +-----+------+
                          |
       +------------------+------------------+
       | (Admin + PIN OR disputed/overdue)   | (Admin refund)
       v                                     v
+------+-------+                      +------+-------+
|   released   | (TERMINAL)           |   refunded   | (TERMINAL)
| order:       |                      | order:       |
|  completed   |                      |  cancelled   |
| listing:sold |                      | listing:     |
| PIN deleted  |                      |  verified    |
+--------------+                      | PIN deleted  |
                                      +--------------+
```

*Note: From any active state (`funded`, `ready_for_pickup`, `out_for_delivery`, `handoff_confirmed`, or `disputed`), an admin can execute `released` (with valid buyer 6-digit PIN, or overdue/disputed override) or `refunded`.*

---

## 3. Formal State Transition Specification

Enforced identically in server code (`validateEscrowTransition` in `src/lib/escrowCore.ts`, `server.ts`) and defense-in-depth Firestore Rules (`isValidAdminEscrowTransition` + buyer rules in `firestore.rules`).

| From State | To State | Authorized Actor | Preconditions | Atomic Firestore Writes | Side Effects & Retry / Idempotency Behavior |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `(checkout)` | `funded` | Verified Buyer (`caller.uid == session.buyerId`) | Valid unexpired `checkoutToken`, `listing.status == 'verified'`, exact `NGN` kobo paid, `buyerId !== sellerId`, reference unclaimed | Update `listings/{id}` (`status: 'reserved'`, `expectedUpdateTime`); Create `orders/{id}` (`exists: false`); Create `escrowPins/{id}` (`exists: false`) | Lock `verify:{reference}`; `claimPaymentReference` (`SET NX`); idempotent retry returns `200 orderCommitted: true` if `orders/{id}` already exists for same buyer/reference; concurrent listing race yields `409`. |
| `funded` | `ready_for_pickup` | Admin | `fulfillmentMethod == 'hub_pickup'`, `order.status == 'reserved'` | Update `orders/{id}` (`escrowStatus`, `escrowStageUpdatedAt`, `updatedAt`, `expectedUpdateTime`) | Lock `order:{id}`; idempotent retry if already `ready_for_pickup` returns `200`. |
| `funded` | `out_for_delivery` | Admin | `fulfillmentMethod == 'local_delivery'`, `order.status == 'reserved'` | Update `orders/{id}` (`escrowStatus`, `escrowStageUpdatedAt`, `updatedAt`, `expectedUpdateTime`) | Lock `order:{id}`; idempotent retry if already `out_for_delivery` returns `200`. |
| `out_for_delivery` | `handoff_confirmed` | Buyer (`order.buyerId`) | `order.status == 'reserved'` | Update `orders/{id}` (`escrowStatus: 'handoff_confirmed'`, timestamps, `expectedUpdateTime`) | Lock `order:{id}`; idempotent retry returns `200`. Does **not** release funds. |
| `funded`, `ready_for_pickup`, `out_for_delivery`, `handoff_confirmed` | `disputed` | Buyer (`order.buyerId`) or Admin | `disputeReason.length >= 3`, `order.status == 'reserved'` | Update `orders/{id}` (`escrowStatus: 'disputed'`, `disputeReason`, `disputeNotes`, timestamps, `expectedUpdateTime`) | Lock `order:{id}`; freezes payout; enables admin `refunded` or disputed `released`. |
| `funded`, `ready_for_pickup`, `out_for_delivery`, `handoff_confirmed`, `disputed` | `released` | Admin | Valid `sellerPayouts/{sellerId}` (`uid == sellerId`, `RCP_*` format; rejects `RCP_TEST_*` when Paystack live); server financial integrity check passes; valid 6-digit PIN (`hmac_v1` match, `<5` failures) **OR** (`bypassPinForDispute === true` AND server verifies `disputed` or `isOverdue`) | Update `orders/{id}` (`status: 'completed'`, `escrowStatus: 'released'`, `transferReference`, `expectedUpdateTime`); Update `listings/{id}` (`status: 'sold'`, `expectedUpdateTime`); **Delete** `escrowPins/{id}` | Lock `order:{id}`; checks `getPayoutRecord(orderId)` before calling Paystack `/transfer` (`reference: trf_{orderId}`); writes `setPayoutRecord` immediately after transfer succeeds so transient Firestore failure reconciles safely on retry without a second transfer; clears PIN lockout counter; retries when `escrowStatus == 'released'` return `200` idempotently. |
| `funded`, `ready_for_pickup`, `out_for_delivery`, `handoff_confirmed`, `disputed` | `refunded` | Admin | Order not already `released` / `completed` | Update `orders/{id}` (`status: 'cancelled'`, `escrowStatus: 'refunded'`, `refundReference`, `disputeNotes`, `expectedUpdateTime`); Update `listings/{id}` (`status: 'verified'`, `buyerId: ''`, `buyerName: ''`, `expectedUpdateTime`); **Delete** `escrowPins/{id}` | Lock `order:{id}`; checks `getRefundRecord(orderId)` before calling Paystack `/refund` (`transaction: order.paymentReference`); writes `setRefundRecord`; retries when `escrowStatus == 'refunded'` return `200` idempotently. |
| `released`, `refunded` | *(any)* | **Nobody** | Terminal lock in server & `firestore.rules` | Blocked (`409` on server, `PERMISSION_DENIED` in Firestore) | Terminal states cannot transition, reopen, or be deleted (`orders` `allow delete: if false`). |
