import { auth } from './firebase';
import type { FulfillmentMethod, PaymentProvider } from '../types/marketplace';

export async function getBearerHeaders(): Promise<Record<string, string>> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Sign in with Google before continuing.');
  }
  const token = await user.getIdToken();
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
  };
}

export interface EscrowConfigResponse {
  paystackEnabled: boolean;
  mode: PaymentProvider;
  commissionRate: number;
  localDeliveryFee: number;
  buyerFeeRate: number;
  stagingFallback?: boolean;
  productionBlocked?: boolean;
}

export interface NigerianBankOption {
  name: string;
  code: string;
}

export interface ResolvedAccountResponse {
  accountName: string;
  accountNumberMasked: string;
  bankCode: string;
  bankName: string;
  recipientCode: string;
  mode: PaymentProvider;
}

export interface CheckoutInitResponse {
  mode: PaymentProvider;
  authorizationUrl?: string;
  accessCode?: string;
  orderId: string;
  reference: string;
  checkoutToken?: string;
  itemAmount: number;
  deliveryFee: number;
  buyerFee: number;
  totalCharge: number;
  sellerCommission: number;
  netSellerPayout: number;
}

export interface VerifiedCheckoutSessionData {
  orderId: string;
  listingId: string;
  fulfillmentMethod: FulfillmentMethod;
  deliveryAddress: string;
  meetupWindow: string;
  itemAmount: number;
  deliveryFee: number;
  totalCharge: number;
  sellerCommission: number;
  netSellerPayout: number;
  handoffPin: string;
}

export interface VerifyPaymentResponse {
  verified: boolean;
  orderCommitted?: boolean;
  mode: PaymentProvider;
  reference: string;
  paidAmountNaira?: number;
  channel?: string;
  session?: VerifiedCheckoutSessionData;
}

export interface TransitionEscrowResponse {
  updated: boolean;
  orderId: string;
  escrowStatus: 'ready_for_pickup' | 'out_for_delivery' | 'handoff_confirmed' | 'disputed';
}

export interface ReleaseEscrowResponse {
  released: boolean;
  orderCommitted?: boolean;
  mode: PaymentProvider;
  transferReference: string;
  payoutStatus?: string;
  payoutNote?: string;
}

export interface RefundEscrowResponse {
  refunded: boolean;
  orderCommitted?: boolean;
  mode: PaymentProvider;
  refundReference: string;
  note?: string;
}

export async function fetchEscrowConfig(): Promise<EscrowConfigResponse> {
  const res = await fetch('/api/escrow/config');
  const data = (await res.json().catch(() => ({}))) as EscrowConfigResponse & {
    error?: string;
  };
  if (!res.ok) {
    throw new Error(data.error || 'Unable to load escrow configuration.');
  }
  return data;
}

export async function fetchNigerianBanks(): Promise<NigerianBankOption[]> {
  const headers = await getBearerHeaders();
  const res = await fetch('/api/escrow/banks', { headers });
  const data = (await res.json().catch(() => ({}))) as {
    banks?: NigerianBankOption[];
    error?: string;
  };
  if (!res.ok || !Array.isArray(data.banks)) {
    throw new Error(data.error || 'Unable to load Nigerian banks list.');
  }
  return data.banks;
}

export async function resolveSellerBankAccount(payload: {
  bankCode: string;
  bankName: string;
  accountNumber: string;
}): Promise<ResolvedAccountResponse> {
  const headers = await getBearerHeaders();
  const res = await fetch('/api/escrow/resolve-account', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  const data = (await res.json().catch(() => ({}))) as ResolvedAccountResponse & {
    error?: string;
  };
  if (!res.ok) {
    throw new Error(data.error || 'Bank account verification failed.');
  }
  return data;
}

export async function initializeEscrowCheckout(payload: {
  listingId: string;
  sellerId: string;
  itemPrice: number;
  deliveryFee?: number;
  fulfillmentMethod: FulfillmentMethod;
  deliveryAddress: string;
  meetupWindow: string;
  idempotencyKey?: string;
}): Promise<CheckoutInitResponse> {
  const headers = await getBearerHeaders();
  const res = await fetch('/api/escrow/checkout', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      ...payload,
      callbackUrl: window.location.origin,
    }),
  });
  const data = (await res.json().catch(() => ({}))) as CheckoutInitResponse & {
    error?: string;
  };
  if (!res.ok) {
    throw new Error(data.error || 'Unable to start escrow checkout.');
  }
  return data;
}

export async function verifyEscrowPayment(payload: {
  reference: string;
  checkoutToken?: string;
  expectedTotal?: number;
  channel?: string;
}): Promise<VerifyPaymentResponse> {
  const headers = await getBearerHeaders();
  const res = await fetch('/api/escrow/verify-payment', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  const data = (await res.json().catch(() => ({}))) as VerifyPaymentResponse & {
    error?: string;
  };
  if (!res.ok) {
    throw new Error(data.error || 'Payment verification failed.');
  }
  return data;
}

export async function transitionEscrowOrder(payload: {
  orderId: string;
  nextStage: 'ready_for_pickup' | 'out_for_delivery' | 'handoff_confirmed' | 'disputed';
  disputeReason?: string;
  disputeNotes?: string;
}): Promise<TransitionEscrowResponse> {
  const headers = await getBearerHeaders();
  const res = await fetch('/api/escrow/transition', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  const data = (await res.json().catch(() => ({}))) as TransitionEscrowResponse & {
    error?: string;
  };
  if (!res.ok) {
    throw new Error(data.error || 'Unable to update escrow order stage.');
  }
  return data;
}

export async function releaseEscrowPayout(payload: {
  orderId: string;
  enteredPin: string;
  bypassPinForDispute?: boolean;
}): Promise<ReleaseEscrowResponse> {
  const headers = await getBearerHeaders();
  const res = await fetch('/api/escrow/release', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  const data = (await res.json().catch(() => ({}))) as ReleaseEscrowResponse & {
    error?: string;
  };
  if (!res.ok) {
    throw new Error(data.error || 'Escrow payout release failed.');
  }
  return data;
}

export async function refundEscrowPayment(payload: {
  orderId: string;
  paymentReference: string;
  paymentProvider: PaymentProvider;
  reason: string;
}): Promise<RefundEscrowResponse> {
  const headers = await getBearerHeaders();
  const res = await fetch('/api/escrow/refund', {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  const data = (await res.json().catch(() => ({}))) as RefundEscrowResponse & {
    error?: string;
  };
  if (!res.ok) {
    throw new Error(data.error || 'Escrow refund request failed.');
  }
  return data;
}
