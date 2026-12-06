export {
  ESCROW_FEES,
  ESCROW_OVERDUE_HOURS,
  calculateEscrowAmounts,
  detectOffPlatformContact,
  getEscrowOverdueInfo,
  getTimestampMillis,
  isSafeImageUri,
  maskPickupLocation,
  normalizeHostileText,
  type CalculatedEscrowAmounts,
  type EscrowOverdueInfo,
} from '../lib/escrowCore';

export type ListingCategory =
  | 'Electronics'
  | 'Course Books'
  | 'Dorm & Desk'
  | 'Furniture & Bedding'
  | 'Bikes & Mobility'
  | 'Appliances & Kitchen'
  | 'Lab & Tools'
  | 'Instruments'
  | 'Sports & Fitness'
  | 'Fashion & Accessories'
  | 'Other';

export type ConditionGrade = 'Mint' | 'Excellent' | 'Good' | 'Fair';

export type VerifiedConditionGrade = ConditionGrade;

export type ListingStatus =
  | 'pending_review'
  | 'verified'
  | 'rejected'
  | 'reserved'
  | 'sold';

export type OrderStatus = 'reserved' | 'completed' | 'cancelled';

export type FulfillmentMethod = 'hub_pickup' | 'local_delivery';

export type EscrowStatus =
  | 'awaiting_payment'
  | 'funded'
  | 'ready_for_pickup'
  | 'out_for_delivery'
  | 'handoff_confirmed'
  | 'released'
  | 'disputed'
  | 'refunded';

export type PaymentProvider = 'paystack' | 'test_escrow';

export interface VerificationCheckItem {
  id: string;
  label: string;
  guidance: string;
  passed: boolean;
}

export type InspectionChecklist = VerificationCheckItem[];

export interface LegacyInspectionChecklist {
  authenticityChecked?: boolean;
  functionalityTested?: boolean;
  conditionMatchesPhotos?: boolean;
  accessoriesVerified?: boolean;
}

export function normalizeChecklist(raw: unknown): VerificationCheckItem[] {
  if (Array.isArray(raw)) {
    return raw
      .slice(0, FIELD_LIMITS.maxChecklistItems)
      .map((entry, idx) => {
        if (!entry || typeof entry !== 'object') return null;
        const obj = entry as Record<string, unknown>;
        const label =
          typeof obj.label === 'string' ? obj.label.trim().slice(0, 160) : '';
        if (label.length < 3) return null;
        const rawId =
          typeof obj.id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(obj.id)
            ? obj.id
            : `chk_${idx + 1}`;
        const guidance =
          typeof obj.guidance === 'string'
            ? obj.guidance.trim().slice(0, 240)
            : '';
        return {
          id: rawId,
          label,
          guidance,
          passed: Boolean(obj.passed),
        };
      })
      .filter((item): item is VerificationCheckItem => item !== null);
  }

  if (raw && typeof raw === 'object') {
    const legacy = raw as LegacyInspectionChecklist;
    return [
      {
        id: 'legacy_authenticity',
        label: 'Authenticity and student ownership verified',
        guidance: '',
        passed: Boolean(legacy.authenticityChecked),
      },
      {
        id: 'legacy_functionality',
        label: 'Core functionality tested',
        guidance: '',
        passed: Boolean(legacy.functionalityTested),
      },
      {
        id: 'legacy_condition',
        label: 'Physical condition matches uploaded photos',
        guidance: '',
        passed: Boolean(legacy.conditionMatchesPhotos),
      },
      {
        id: 'legacy_accessories',
        label: 'Included accessories confirmed present',
        guidance: '',
        passed: Boolean(legacy.accessoriesVerified),
      },
    ];
  }

  return [];
}

export interface Listing {
  id: string;
  title: string;
  price: number;
  originalRetailPrice: number;
  category: ListingCategory;
  conditionGrade: ConditionGrade;
  pickupLocation: string;
  allowLocalDelivery?: boolean;
  deliveryFee?: number;
  images: string[];
  shortSummary: string;
  fullDetails: string;
  sellerId: string;
  sellerName: string;
  status: ListingStatus;
  inspectionNotes: string;
  inspectionChecklist: InspectionChecklist;
  inspectorName: string;
  buyerId: string;
  buyerName: string;
  createdAt?: unknown;
  updatedAt?: unknown;
  isPreviewOnly?: boolean;
}

export interface ListingMedia {
  id: string;
  listingId: string;
  sellerId: string;
  images: string[];
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface Order {
  id: string;
  listingId: string;
  listingTitle: string;
  price: number;
  pickupLocation: string;
  conditionGrade: ConditionGrade;
  sellerId: string;
  sellerName: string;
  buyerId: string;
  buyerName: string;
  status: OrderStatus;
  meetupWindow: string;
  fulfillmentMethod?: FulfillmentMethod;
  deliveryAddress?: string;
  itemAmount?: number;
  deliveryFee?: number;
  sellerCommission?: number;
  netSellerPayout?: number;
  escrowStatus?: EscrowStatus;
  paymentProvider?: PaymentProvider;
  paymentReference?: string;
  handoffPinHash?: string;
  transferReference?: string;
  refundReference?: string;
  disputeReason?: string;
  disputeNotes?: string;
  escrowStageUpdatedAt?: unknown;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface ListingQuestion {
  id: string;
  listingId: string;
  sellerId: string;
  askerId: string;
  askerName: string;
  question: string;
  answer: string;
  createdAt?: unknown;
  answeredAt?: unknown;
}

export interface EscrowPinRecord {
  orderId: string;
  buyerId: string;
  sellerId: string;
  pin: string;
  createdAt?: unknown;
}

export interface SellerPayoutProfile {
  uid: string;
  bankName: string;
  bankCode: string;
  accountNumberMasked: string;
  accountName: string;
  recipientCode: string;
  updatedAt?: unknown;
}

export interface UserProfile {
  uid: string;
  email: string;
  displayName: string;
  campusHub: string;
  role: 'student' | 'admin';
  createdAt?: unknown;
  updatedAt?: unknown;
}

export const LISTING_CATEGORIES: ListingCategory[] = [
  'Electronics',
  'Course Books',
  'Dorm & Desk',
  'Furniture & Bedding',
  'Bikes & Mobility',
  'Appliances & Kitchen',
  'Lab & Tools',
  'Instruments',
  'Sports & Fitness',
  'Fashion & Accessories',
  'Other',
];

export const CONDITION_OPTIONS: ConditionGrade[] = [
  'Mint',
  'Excellent',
  'Good',
  'Fair',
];

export const MEETUP_WINDOWS: string[] = [
  'Today, 2:00 PM - 5:00 PM',
  'Tomorrow, 10:00 AM - 1:00 PM',
  'Tomorrow, 2:00 PM - 5:00 PM',
  'This Week, Campus Desk Hours',
];

export const FIELD_LIMITS = {
  idMax: 128,
  titleMin: 3,
  titleMax: 90,
  priceMax: 50000000,
  pickupMin: 2,
  pickupMax: 160,
  minPhotos: 2,
  maxPhotos: 6,
  maxPhotoBytes: 160000,
  maxChecklistItems: 8,
  checkLabelMin: 3,
  checkLabelMax: 160,
  checkGuidanceMax: 240,
  shortSummaryMin: 5,
  shortSummaryMax: 140,
  fullDetailsMin: 10,
  fullDetailsMax: 2500,
  sellerNameMax: 50,
  inspectionNotesMax: 1500,
  inspectorNameMax: 60,
  buyerNameMax: 50,
  meetupWindowMax: 80,
  questionMin: 5,
  questionMax: 300,
  answerMin: 2,
  answerMax: 500,
} as const;

export const BOOTSTRAPPED_ADMIN_EMAIL = 'seanorugbo4@gmail.com';

export function formatNaira(amount: number): string {
  return `\u20A6${amount.toLocaleString('en-NG')}`;
}
