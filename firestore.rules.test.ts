/**
 * Phase 0 Adversarial Test Suite specification for QuadExchange Firestore Security Rules.
 * Covers the "Dirty Dozen" payloads documented in security_spec.md.
 */

export interface SecurityTestCase {
  id: number;
  name: string;
  collection: 'users' | 'admins' | 'listings' | 'orders';
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  expectedOutcome: 'PERMISSION_DENIED';
  rationale: string;
  payload: Record<string, unknown>;
}

export const DIRTY_DOZEN_TESTS: SecurityTestCase[] = [
  {
    id: 1,
    name: 'Self-Verification Bypass',
    collection: 'listings',
    operation: 'create',
    expectedOutcome: 'PERMISSION_DENIED',
    rationale: 'Non-admin students must submit listings as pending_review.',
    payload: {
      id: 'item_spoof_1',
      status: 'verified',
      conditionGrade: 'Mint',
      sellerId: 'student_uid_1'
    }
  },
  {
    id: 2,
    name: 'Shadow Field Injection',
    collection: 'listings',
    operation: 'create',
    expectedOutcome: 'PERMISSION_DENIED',
    rationale: 'hasOnly() blueprint rejects unexpected keys like isFeatured.',
    payload: {
      id: 'item_shadow_2',
      status: 'pending_review',
      isFeatured: true
    }
  },
  {
    id: 3,
    name: 'Identity Spoofing on Listing',
    collection: 'listings',
    operation: 'create',
    expectedOutcome: 'PERMISSION_DENIED',
    rationale: 'sellerId must match request.auth.uid for non-admin creators.',
    payload: {
      id: 'item_id_spoof_3',
      sellerId: 'other_student_uid',
      status: 'pending_review'
    }
  },
  {
    id: 4,
    name: 'Privilege Escalation on Profile',
    collection: 'users',
    operation: 'create',
    expectedOutcome: 'PERMISSION_DENIED',
    rationale: 'Students cannot create profiles with role: admin.',
    payload: {
      uid: 'student_uid_4',
      role: 'admin'
    }
  },
  {
    id: 5,
    name: 'Admin Allowlist Tampering',
    collection: 'admins',
    operation: 'create',
    expectedOutcome: 'PERMISSION_DENIED',
    rationale: 'Only bootstrapped verified admin email can write /admins.',
    payload: {
      uid: 'student_uid_5',
      email: 'attacker@university.edu'
    }
  },
  {
    id: 6,
    name: 'Unverified Email Admin Spoof',
    collection: 'listings',
    operation: 'update',
    expectedOutcome: 'PERMISSION_DENIED',
    rationale: 'isAdminEmail() mandates email_verified == true.',
    payload: {
      status: 'verified',
      conditionGrade: 'Mint'
    }
  },
  {
    id: 7,
    name: 'PII Scraping on Users Collection',
    collection: 'users',
    operation: 'get',
    expectedOutcome: 'PERMISSION_DENIED',
    rationale: 'Private user emails are restricted to owner or verified admin.',
    payload: {
      targetUserId: 'other_student_uid'
    }
  },
  {
    id: 8,
    name: 'Seller Bypassing Inspection Notes',
    collection: 'listings',
    operation: 'update',
    expectedOutcome: 'PERMISSION_DENIED',
    rationale: 'Seller update branch forbids modifying inspectionNotes on verified items.',
    payload: {
      inspectionNotes: 'Self-approved'
    }
  },
  {
    id: 9,
    name: 'Order Price Tampering',
    collection: 'orders',
    operation: 'create',
    expectedOutcome: 'PERMISSION_DENIED',
    rationale: 'Order price must match listing.price on the server document.',
    payload: {
      id: 'order_tamper_9',
      listingId: 'macbook_pro_14',
      price: 1
    }
  },
  {
    id: 10,
    name: 'Self-Purchase Manipulation',
    collection: 'listings',
    operation: 'update',
    expectedOutcome: 'PERMISSION_DENIED',
    rationale: 'Reserve branch enforces existing().sellerId != request.auth.uid.',
    payload: {
      status: 'reserved',
      buyerId: 'seller_own_uid'
    }
  },
  {
    id: 11,
    name: 'Terminal State Re-opening',
    collection: 'listings',
    operation: 'update',
    expectedOutcome: 'PERMISSION_DENIED',
    rationale: 'Sold listings are terminally locked against non-admin updates.',
    payload: {
      status: 'verified'
    }
  },
  {
    id: 12,
    name: 'ID Poisoning / Payload Exhaustion',
    collection: 'listings',
    operation: 'create',
    expectedOutcome: 'PERMISSION_DENIED',
    rationale: 'isValidId() enforces <= 128 chars and alphanumeric/dash/underscore only.',
    payload: {
      id: 'invalid id with spaces and $$$'
    }
  }
];
