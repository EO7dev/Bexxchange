# Security Summary

**Reviewed Files**: 14
**Issues Resolved**: 9

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Open Redirect on Paystack Callback | `server.ts` | 272 | Client-supplied `callbackUrl` could redirect post-checkout browsers to an external domain if altered in transit. | High | Fixed | Added `pinSafeCallbackUrl` (`resolveAllowedOrigins`) to allowlist only verified same-origin or `APP_URL` origins before calling Paystack initialize. |
| Prototype Pollution & Unbounded JSON Bodies | `server.ts`, `src/lib/securityStore.ts` | 420, 555 | API endpoints accepted arbitrarily shaped JSON keys without blocking `__proto__`, `constructor`, or `prototype` properties or enforcing `Content-Type` / body size caps. | High | Fixed | Enforced `application/json` (`415`), `64kb` body cap (`413`), `hasPrototypePollutionKeys`, and strict per-endpoint field allowlists via `validateStrictBody` (`400`). |
| Missing HTTP Security Headers & Permissive CORS | `server.ts` | 364 | Responses lacked strict CSP, clickjacking `frame-ancestors`, `nosniff`, and same-origin `/api/*` validation. | Medium | Fixed | Added global CSP (`object-src 'none'`), `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, HSTS in production, and strict `Origin` rejection (`403`) on `/api/*`. |
| Production Fallback Without Secrets | `server.ts` | 349 | Missing payment or signing keys in production could silently fall back to internal test escrow mode. | High | Fixed | Production now fails closed (`503`) on `/api/escrow/*` endpoints unless `PAYSTACK_SECRET_KEY` and `ESCROW_SIGNING_SECRET` are configured or `ALLOW_TEST_ESCROW=true` is explicitly set for staging. |
| Single-Instance Checkout State & Replay | `server.ts`, `src/lib/securityStore.ts` | 485, 1038 | Checkout verification relied solely on in-process maps, risking multi-instance misses and unbounded memory growth. | High | Fixed | Replaced in-memory state with AES-256-GCM sealed `checkoutToken` payloads, `409 Conflict` payment reference replay locks, LRU-bounded TTL maps, and optional `REDIS_URL` shared storage. |
| Unicode Zero-Width Contact Evasion | `src/lib/escrowCore.ts` | 174 | Zero-width spaces or fullwidth homoglyphs could bypass phone/link/social contact filters in listings and Q&A. | Medium | Fixed | Added `normalizeHostileText` (NFKC normalization + invisible/bidirectional/control character stripping) across client forms, `detectOffPlatformContact`, and backend routes. |
| Unsafe Image URI & SVG XSS Vector | `src/lib/escrowCore.ts`, `src/components/ProductImage.tsx`, `firestore.rules` | 189, 66, 119 | Unvalidated image strings or `data:image/svg+xml` payloads could slip into listing photos. | High | Fixed | Enforced strict `isSafeImageUri` allowlisting local `/src/assets/images/*` and raster `jpeg`/`jpg`/`png`/`webp` base64 data URIs in UI, upload pipeline, and Firestore rules. |
| Firestore Terminal Order Mutation & Media Enumeration | `firestore.rules` | 443, 537 | Non-admin order updates did not explicitly block terminal states, and storing full gallery arrays on catalog docs risked read amplification at 45k users. | Medium | Fixed | Locked `completed`, `cancelled`, `released`, and `refunded` orders against non-admin updates; moved multi-photo galleries into `/listingMedia/{listingId}` with `allow list: if false;` and safe owner/status checks. |
| Transitive Dependency Advisories (`@grpc/grpc-js`) | `package.json` | 28 | Lockfile audit flags 2 transitive advisories inside `@grpc/grpc-js@1.9.16` pulled by `firebase` / `firebase-admin`. | Low | Needs Follow-Up | Both `firebase` (`^13.4.0`) and `firebase-admin` (`^14.5.1`) are already on the latest available releases, and `server.ts` uses only `firebase-admin/app` and `firebase-admin/auth` (not Firestore gRPC); monitor upstream SDK updates. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| Firebase Token & Admin Authorization | `server.ts` | Every privileged escrow, payout, refund, and AI checklist route calls `verifyCallerToken` (requiring verified email) and checks `BOOTSTRAPPED_ADMIN_EMAIL`. |
| Cryptography & Timing-Safe Comparisons | `server.ts` | Buyer 6-digit handoff PINs use HMAC-SHA256 (`hmac_v1:`), Paystack webhooks validate HMAC-SHA512 on raw request buffers, and digests compare via `crypto.timingSafeEqual`. |
| Brute-Force & Abuse Rate Limiting | `server.ts`, `src/lib/securityStore.ts` | Per-IP and per-UID rate limits (`429`) guard AI, NUBAN lookup, checkout, verify, release, and refund routes; 5 wrong PIN guesses trigger a 15-minute order lockout. |
| Firestore Price & Escrow Integrity | `firestore.rules` | Order creation validates `itemAmount`, `deliveryFee`, `sellerCommission`, and `netSellerPayout` against the live `/listings/{id}` document, prevents self-purchase, and requires verified seller NUBAN before going live. |
| 45k-User Read & Media Scaling | `src/App.tsx`, `firestore.indexes.json` | Catalog (`limit(24)`), admin queues (`limit(25)`), and Q&A (`limit(25)`) use cursor pagination (`startAfter`), server counts (`getCountFromServer`), composite indexes, compact single thumbnails on listings, and lazy-loaded `/listingMedia/{id}` galleries. |

---

## PoC Verification

### 1. Open Redirect via Tampered Paystack `callbackUrl`
#### Summary
| Field | Value |
|---|---|
| Issue Type | Open Redirect in Checkout Initialization |
| Impact | High |
| Affected File | `server.ts:272` |
| Test Scenario | Authenticated buyer POSTs `callbackUrl: "https://evil-phishing.example/redirect"` to `/api/escrow/checkout`. |

#### How It Was Fixed
`pinSafeCallbackUrl` checks `callbackUrl` against `resolveAllowedOrigins(req, trustedOriginOverride)` and discards any origin outside the app's host or `APP_URL`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Untrusted `callbackUrl` arrives at `POST /api/escrow/checkout` (`server.ts:959`) | Extracted as candidate string |
| 2 | `pinSafeCallbackUrl` parses `new URL(candidate)` and tests `allowed.has(parsed.origin)` (`server.ts:283`) | Hostile origin fails allowlist check |
| 3 | Falls back to pinned `https://bexxchange.campus.edu.ng` before calling Paystack (`server.ts:1082`) | **Handled Safely** |

#### Conclusion
**Fix Verified** - Hostile redirect destinations are stripped before Paystack checkout initialization.

---

### 2. Prototype Pollution & Unexpected Field Injection
#### Summary
| Field | Value |
|---|---|
| Issue Type | Malicious JSON Property Injection |
| Impact | High |
| Affected File | `src/lib/securityStore.ts:555` |
| Test Scenario | Client sends `{"__proto__":{"isAdmin":true},"listingId":"item_1","sellerId":"seller_uid","itemPrice":20000}` to `/api/escrow/checkout`. |

#### How It Was Fixed
`validateStrictBody` scans objects recursively up to depth 5 using `Object.getOwnPropertyNames` to block `__proto__`, `constructor`, and `prototype`, then rejects any field outside each endpoint's explicit allowlist.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `express.json({ limit: '64kb' })` parses JSON body (`server.ts:422`) | Enters route handler |
| 2 | `validateStrictBody(req.body, ...)` invokes `hasPrototypePollutionKeys` (`src/lib/securityStore.ts:580`) | Detects `__proto__` own property |
| 3 | Route immediately returns HTTP `400` (`server.ts:935`) | **Handled Safely** |

#### Conclusion
**Fix Verified** - Prototype-polluting payloads and unexpected fields are rejected before any business logic executes.

---

### 3. Stealth Unicode Contact Evasion & SVG XSS Image Payload
#### Summary
| Field | Value |
|---|---|
| Issue Type | Filter Bypass & Unsafe Media URI |
| Impact | High |
| Affected File | `src/lib/escrowCore.ts:174`, `firestore.rules:119` |
| Test Scenario | Seller submits phone `"Call 080\u200B3123\u200B4567\uFEFF"` or photo URI `"data:image/svg+xml;base64,..."`. |

#### How It Was Fixed
`normalizeHostileText` applies NFKC normalization and strips zero-width/bidirectional characters before `detectOffPlatformContact` runs, while `isSafeImageUri` (mirrored in `firestore.rules`) strictly permits only local `/src/assets/images/*` paths and raster `jpeg`/`jpg`/`png`/`webp` data URIs.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Stealth string enters `detectOffPlatformContact` (`src/lib/escrowCore.ts:203`) | Normalized to `"Call 08031234567"` |
| 2 | Digit regex matches `08031234567` (`src/lib/escrowCore.ts:206`) | Returns blocking violation |
| 3 | `isSafeImageUri` & `firestore.rules` regex test SVG data URI (`src/lib/escrowCore.ts:196`) | **Handled Safely** |

#### Conclusion
**Fix Verified** - Invisible Unicode bypasses and executable SVG/external image URIs are rejected in both application code and Firestore rules.

---

### 4. Multi-Instance Verification, Replay Lock & Production Fail-Closed Gate
#### Summary
| Field | Value |
|---|---|
| Issue Type | Cross-Instance Token Replay & Missing Secret Fallback |
| Impact | High |
| Affected File | `server.ts:349`, `server.ts:1218` |
| Test Scenario | Replaying a claimed Paystack reference across two independent server instances, and calling `/api/escrow/checkout` in production with missing secrets. |

#### How It Was Fixed
Checkout emits an AES-256-GCM sealed `checkoutToken` bound to `buyerId` and `orderId`; payment verification claims `reference` atomically (`409 Conflict` on replay); and production startup without `PAYSTACK_SECRET_KEY`/`ESCROW_SIGNING_SECRET` returns `503` unless `ALLOW_TEST_ESCROW=true` is explicitly enabled.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Instance B unseals `checkoutToken` (`server.ts:1218`) and verifies buyer match | Token verified without shared RAM |
| 2 | Second order attempts same reference; `store.claimPaymentReference` fails (`server.ts:1256`) | Returns HTTP `409 Conflict` |
| 3 | Unconfigured production call hits `isProductionConfigBlocked()` (`server.ts:898`) | **Handled Safely** (`503`) |

#### Conclusion
**Fix Verified** - Payment references cannot be replayed across orders, and unconfigured production environments fail closed.
