# QuadExchange Security Specification (Phase 0)

## 1. Data Invariants
1. **Identity Integrity**: A `UserProfile` document under `/users/{userId}` can only be read or created by `request.auth.uid == userId` or an authenticated verified admin, and non-admins can never assign `role: "admin"` or escalate their role on update.
2. **PII Isolation**: Private emails live exclusively in `/users/{userId}` and `/admins/{adminId}` (never exposed in `/listings` or `/orders`). Public `listings` only store a display handle (`sellerName`).
3. **Mandatory Manual Verification Gate**: A student creating a `/listings/{listingId}` document MUST start with `status: "pending_review"`, `conditionGrade: "Pending Grade"`, `inspectionNotes: ""`, and `buyerId: ""`. Sellers can never self-verify (`status: "verified"`).
4. **Admin Review Exclusivity**: Only a verified administrator (`isAdmin()` with `email_verified == true`) can transition a listing from `pending_review` to `verified` or `rejected`, assign `conditionGrade`, and author `inspectionNotes` / `inspectionChecklist`.
5. **Atomic Order Reservation**: An `/orders/{orderId}` record can only be created when `buyerId == request.auth.uid`, `buyerId != sellerId`, `status == "reserved"`, and the referenced `/listings/{listingId}` is atomically updated in the same batch (`getAfter`) to `status == "reserved"` and `buyerId == request.auth.uid`.
6. **Terminal State Locking**: Once a listing reaches `status: "sold"`, or an order reaches `status: "completed"` or `"cancelled"`, non-admin writes are unconditionally rejected.
7. **Temporal Integrity**: `createdAt` and `updatedAt` must equal `request.time` on create; `createdAt` is immutable on update and `updatedAt == request.time`.

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Self-Verification Bypass**: Seller creates a listing with `status: "verified"` and `conditionGrade: "A+ Mint"`. -> `PERMISSION_DENIED`
2. **Shadow Field Injection**: Seller creates a listing with an extra ghost key `isFeatured: true`. -> `PERMISSION_DENIED`
3. **Identity Spoofing on Listing**: User A attempts to create `/listings/item-1` with `sellerId: "user-b"`. -> `PERMISSION_DENIED`
4. **Privilege Escalation on Profile**: Student creates `/users/{uid}` with `role: "admin"`. -> `PERMISSION_DENIED`
5. **Admin Allowlist Tampering**: Non-admin attempts to create `/admins/{uid}`. -> `PERMISSION_DENIED`
6. **Unverified Email Admin Spoof**: Token claims `email: "seanorugbo4@gmail.com"` with `email_verified: false` tries to approve a listing. -> `PERMISSION_DENIED`
7. **PII Scraping**: Signed-in student tries `get` on `/users/other-student-uid`. -> `PERMISSION_DENIED`
8. **Seller Bypassing Inspection Notes**: Seller updates their own verified listing's `conditionGrade` or `inspectionNotes`. -> `PERMISSION_DENIED`
9. **Reserving Unverified Item**: Buyer tries to create an order for a listing still in `pending_review` without atomic listing lock. -> `PERMISSION_DENIED`
10. **Self-Purchase Manipulation**: Seller tries to reserve their own verified listing (`buyerId == sellerId`). -> `PERMISSION_DENIED`
11. **Terminal State Re-opening**: Buyer or seller tries to update a `sold` listing back to `verified`. -> `PERMISSION_DENIED`
12. **ID Poisoning / Payload Exhaustion**: Attacker writes a 2KB document ID or a 5,000-char `title` string. -> `PERMISSION_DENIED`
