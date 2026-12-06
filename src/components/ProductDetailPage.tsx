import React from 'react';
import type { User } from 'firebase/auth';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Lock,
  MapPin,
  MessageSquare,
  ShieldCheck,
  Truck,
  User as UserIcon,
} from 'lucide-react';
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '../../components/ui/accordion';
import { Button } from '../../components/ui/button';
import { Card, CardContent } from '../../components/ui/card';
import { Input } from '../../components/ui/input';
import { Separator } from '../../components/ui/separator';
import { Textarea } from '../../components/ui/textarea';
import { ProductImage } from './ProductImage';
import {
  ESCROW_FEES,
  FIELD_LIMITS,
  detectOffPlatformContact,
  formatNaira,
  maskPickupLocation,
  normalizeChecklist,
  normalizeHostileText,
  type ConditionGrade,
  type Listing,
  type ListingQuestion,
  type Order,
} from '../types/marketplace';

interface ProductDetailPageProps {
  listing: Listing;
  galleryImages?: string[];
  galleryLoading?: boolean;
  activeOrder?: Order | null;
  questions: ListingQuestion[];
  hasMoreQuestions?: boolean;
  loadingMoreQuestions?: boolean;
  user: User | null;
  isAdmin: boolean;
  backLabel: string;
  onBack: () => void;
  onOpenInspectionDesk?: () => void;
  onOpenActivity?: () => void;
  onSignIn: () => void;
  onOpenCheckout: (listing: Listing) => void;
  onAskQuestion: (listing: Listing, question: string) => Promise<void>;
  onAnswerQuestion: (questionItem: ListingQuestion, answer: string) => Promise<void>;
  onLoadMoreQuestions?: () => void;
  onCompleteSale: (listing: Listing) => Promise<void>;
  onCancelReservation: (listing: Listing) => Promise<void>;
}

const CONDITION_SUMMARY: Record<ConditionGrade, string> = {
  Mint: 'Like new with minimal to no visible wear',
  Excellent: 'Lightly used with clean finish and full function',
  Good: 'Normal campus wear, tested and fully working',
  Fair: 'Visible cosmetic wear, verified functional',
};

export function ProductDetailPage({
  listing,
  galleryImages,
  galleryLoading,
  activeOrder,
  questions,
  hasMoreQuestions,
  loadingMoreQuestions,
  user,
  isAdmin,
  backLabel,
  onBack,
  onOpenInspectionDesk,
  onOpenActivity,
  onSignIn,
  onOpenCheckout,
  onAskQuestion,
  onAnswerQuestion,
  onLoadMoreQuestions,
  onCompleteSale,
  onCancelReservation,
}: ProductDetailPageProps) {
  const [submitting, setSubmitting] = React.useState(false);
  const [activePhotoIndex, setActivePhotoIndex] = React.useState(0);
  const [questionText, setQuestionText] = React.useState('');
  const [qaError, setQaError] = React.useState('');
  const [postingQuestion, setPostingQuestion] = React.useState(false);
  const [answerDrafts, setAnswerDrafts] = React.useState<Record<string, string>>({});
  const [answeringId, setAnsweringId] = React.useState<string | null>(null);

  React.useEffect(() => {
    setActivePhotoIndex(0);
    setQuestionText('');
    setQaError('');
    setAnswerDrafts({});
  }, [listing.id]);

  const photos =
    galleryImages && galleryImages.length > 0
      ? galleryImages
      : listing.images?.length
      ? listing.images
      : [''];
  const safePhotoIndex = Math.min(activePhotoIndex, photos.length - 1);
  const activePhoto = photos[safePhotoIndex] ?? '';

  const discountPct =
    listing.originalRetailPrice > listing.price
      ? Math.round(
          ((listing.originalRetailPrice - listing.price) /
            listing.originalRetailPrice) *
            100
        )
      : 0;

  const isSeller = Boolean(user && user.uid === listing.sellerId);
  const isBuyer = Boolean(user && user.uid === listing.buyerId);
  const canSeeExactPickup = isSeller || isBuyer || isAdmin;
  const displayPickupLocation = canSeeExactPickup
    ? listing.pickupLocation
    : maskPickupLocation(listing.pickupLocation);

  const isSealedVerified =
    listing.status === 'verified' ||
    listing.status === 'reserved' ||
    listing.status === 'sold';

  const checklistItems = React.useMemo(
    () => normalizeChecklist(listing.inspectionChecklist),
    [listing.inspectionChecklist]
  );

  const passedCheckCount = checklistItems.filter((item) => item.passed).length;

  const handleBuyClick = () => {
    if (!user) {
      onSignIn();
      return;
    }
    onOpenCheckout(listing);
  };

  const handleCompleteClick = async () => {
    setSubmitting(true);
    try {
      await onCompleteSale(listing);
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancelClick = async () => {
    setSubmitting(true);
    try {
      await onCancelReservation(listing);
    } finally {
      setSubmitting(false);
    }
  };

  const handleAskSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setQaError('');
    if (!user) {
      onSignIn();
      return;
    }
    const clean = normalizeHostileText(questionText, FIELD_LIMITS.questionMax);
    if (clean.length < FIELD_LIMITS.questionMin) {
      setQaError(`Enter at least ${FIELD_LIMITS.questionMin} characters.`);
      return;
    }
    const contactLeak = detectOffPlatformContact(clean);
    if (contactLeak) {
      setQaError(contactLeak);
      return;
    }
    setPostingQuestion(true);
    try {
      await onAskQuestion(listing, clean);
      setQuestionText('');
    } catch (err) {
      setQaError(err instanceof Error ? err.message : 'Unable to post question.');
    } finally {
      setPostingQuestion(false);
    }
  };

  const handleAnswerSubmit = async (qItem: ListingQuestion) => {
    setQaError('');
    const draft = normalizeHostileText(
      answerDrafts[qItem.id] || '',
      FIELD_LIMITS.answerMax
    );
    if (draft.length < FIELD_LIMITS.answerMin) {
      setQaError(`Answer must be at least ${FIELD_LIMITS.answerMin} characters.`);
      return;
    }
    const contactLeak = detectOffPlatformContact(draft);
    if (contactLeak) {
      setQaError(contactLeak);
      return;
    }
    setAnsweringId(qItem.id);
    try {
      await onAnswerQuestion(qItem, draft);
      setAnswerDrafts((prev) => {
        const next = { ...prev };
        delete next[qItem.id];
        return next;
      });
    } catch (err) {
      setQaError(err instanceof Error ? err.message : 'Unable to post answer.');
    } finally {
      setAnsweringId(null);
    }
  };

  const handlePrevPhoto = () => {
    setActivePhotoIndex((prev) => (prev - 1 + photos.length) % photos.length);
  };

  const handleNextPhoto = () => {
    setActivePhotoIndex((prev) => (prev + 1) % photos.length);
  };

  const statusText = (() => {
    switch (listing.status) {
      case 'verified':
        return 'Available for escrow';
      case 'reserved':
        return 'Locked in escrow';
      case 'sold':
        return 'Sold and handed off';
      case 'pending_review':
        return 'Pending manual verification';
      case 'rejected':
        return 'Revision requested by reviewer';
    }
  })();

  const canDeliver = listing.allowLocalDelivery !== false;
  const deliveryFee =
    listing.deliveryFee && listing.deliveryFee > 0
      ? listing.deliveryFee
      : ESCROW_FEES.defaultLocalDeliveryFee;
  const showMobileActionBar = listing.status === 'verified' && !isSeller;

  return (
    <div className={showMobileActionBar ? 'pb-24 md:pb-16' : 'pb-16'}>
      {/* Top Breadcrumb Navigation Strip */}
      <div className="border-b border-border bg-card">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-12 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={onBack}
              className="inline-flex items-center gap-1.5 py-2 text-sm font-medium text-foreground hover:text-primary transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm"
            >
              <ArrowLeft className="h-4 w-4 shrink-0" />
              <span>{backLabel}</span>
            </button>
            <span
              aria-hidden="true"
              className="hidden sm:inline text-muted-foreground text-xs"
            >
              /
            </span>
            <span className="hidden sm:inline text-xs text-muted-foreground whitespace-nowrap shrink-0">
              {listing.category}
            </span>
            <span
              aria-hidden="true"
              className="hidden md:inline text-muted-foreground text-xs"
            >
              /
            </span>
            <span className="hidden md:inline text-xs text-muted-foreground truncate">
              {listing.title}
            </span>
          </div>

          <span className="text-xs font-sans tabular-nums text-muted-foreground whitespace-nowrap shrink-0">
            ID {listing.id}
          </span>
        </div>
      </div>

      {/* Main Responsive Two-Column Product Detail Grid */}
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-6 sm:pt-8">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 items-start">
          {/* Left Column: Responsive Photo Gallery + Verified Item Q&A */}
          <div className="lg:col-span-7 space-y-6">
            <div className="space-y-4">
              <div className="relative aspect-[4/3] w-full rounded-xl overflow-hidden border border-border bg-card">
                <ProductImage
                  src={activePhoto}
                  alt={`${listing.title} photo ${safePhotoIndex + 1}`}
                  category={listing.category}
                  title={listing.title}
                />

                {photos.length > 1 && (
                  <>
                    <button
                      type="button"
                      onClick={handlePrevPhoto}
                      aria-label="Previous photo"
                      className="absolute left-3 top-1/2 -translate-y-1/2 h-11 w-11 rounded-lg bg-card/90 border border-border text-foreground flex items-center justify-center hover:bg-card transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <ChevronLeft className="h-5 w-5" />
                    </button>
                    <button
                      type="button"
                      onClick={handleNextPhoto}
                      aria-label="Next photo"
                      className="absolute right-3 top-1/2 -translate-y-1/2 h-11 w-11 rounded-lg bg-card/90 border border-border text-foreground flex items-center justify-center hover:bg-card transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <ChevronRight className="h-5 w-5" />
                    </button>
                    <div className="absolute bottom-3 right-3 px-2.5 py-1 rounded-md bg-foreground/80 text-background text-xs font-sans tabular-nums">
                      {safePhotoIndex + 1} / {photos.length}
                    </div>
                  </>
                )}
              </div>

              {galleryLoading && photos.length <= 1 ? (
                <div className="grid grid-cols-4 sm:grid-cols-6 gap-2.5">
                  {Array.from({ length: 3 }).map((_, idx) => (
                    <div
                      key={idx}
                      className="aspect-[4/3] rounded-lg border border-border bg-muted animate-pulse"
                    />
                  ))}
                </div>
              ) : (
                photos.length > 1 && (
                  <div
                    role="tablist"
                    aria-label="Product gallery thumbnails"
                    className="grid grid-cols-4 sm:grid-cols-6 gap-2.5"
                  >
                    {photos.map((imgSrc, idx) => {
                      const isActive = idx === safePhotoIndex;
                      return (
                        <button
                          key={idx}
                          type="button"
                          role="tab"
                          aria-selected={isActive}
                          aria-label={`View photo ${idx + 1} of ${photos.length}`}
                          onClick={() => setActivePhotoIndex(idx)}
                          className={`aspect-[4/3] rounded-lg overflow-hidden border bg-card transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                            isActive
                              ? 'border-primary ring-2 ring-primary/30 opacity-100'
                              : 'border-border opacity-75 hover:opacity-100'
                          }`}
                        >
                          <ProductImage
                            src={imgSrc}
                            alt={`${listing.title} thumbnail ${idx + 1}`}
                            category={listing.category}
                            title={listing.title}
                          />
                        </button>
                      );
                    })}
                  </div>
                )
              )}
            </div>

            {/* Verified Item Q&A (Contact-Filtered Anti-Bypass Thread) */}
            <div className="bg-card border border-border rounded-xl p-6 space-y-4">
              <div className="flex items-center justify-between gap-3 pb-3 border-b border-border">
                <div className="space-y-0.5">
                  <h2 className="text-sm font-semibold text-foreground flex items-center gap-2">
                    <MessageSquare className="h-4 w-4 text-primary" />
                    <span>Item Q&amp;A</span>
                  </h2>
                  <p className="text-xs text-muted-foreground">
                    Ask about specs or pickup timing. Phone numbers, emails, handles, and links are blocked to keep buyer protection intact.
                  </p>
                </div>
                <span className="text-xs font-sans tabular-nums text-muted-foreground shrink-0">
                  {questions.length} {questions.length === 1 ? 'question' : 'questions'}
                </span>
              </div>

              {listing.status === 'verified' && !isSeller && !listing.isPreviewOnly && (
                <form onSubmit={handleAskSubmit} className="space-y-2.5">
                  <div className="flex flex-col sm:flex-row gap-2">
                    <Textarea
                      rows={2}
                      value={questionText}
                      onChange={(e) => setQuestionText(e.target.value)}
                      maxLength={FIELD_LIMITS.questionMax}
                      placeholder={
                        user
                          ? 'Ask the seller about accessories, battery health, or campus hub drop-off...'
                          : 'Sign in with Google to ask a question...'
                      }
                      className="text-xs min-h-[44px]"
                    />
                    <Button
                      type="submit"
                      disabled={postingQuestion}
                      className="sm:self-end h-10 px-4 text-xs shrink-0 cursor-pointer"
                    >
                      {postingQuestion
                        ? 'Posting...'
                        : user
                        ? 'Ask Question'
                        : 'Sign In to Ask'}
                    </Button>
                  </div>
                </form>
              )}

              {qaError && (
                <div className="flex items-start gap-2 text-xs text-destructive bg-destructive/10 border border-destructive/20 rounded-md p-3">
                  <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                  <span>{qaError}</span>
                </div>
              )}

              {questions.length === 0 ? (
                <p className="text-xs text-muted-foreground py-2">
                  No questions posted for this item yet.
                </p>
              ) : (
                <>
                  <div className="divide-y divide-border">
                    {questions.map((qItem) => (
                      <div key={qItem.id} className="py-3.5 first:pt-1 last:pb-1 space-y-2">
                        <div className="space-y-1">
                          <div className="flex items-center gap-2 text-xs text-muted-foreground">
                            <span className="font-semibold text-foreground">
                              {qItem.askerName}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>Question</span>
                          </div>
                          <p className="text-sm text-foreground leading-relaxed">
                            {qItem.question}
                          </p>
                        </div>

                        {qItem.answer ? (
                          <div className="pl-3 border-l border-border space-y-0.5">
                            <span className="text-[11px] font-semibold text-primary block">
                              Seller Reply · {listing.sellerName}
                            </span>
                            <p className="text-xs text-foreground/90 leading-relaxed">
                              {qItem.answer}
                            </p>
                          </div>
                        ) : isSeller || isAdmin ? (
                          <div className="flex items-center gap-2 pt-1">
                            <Input
                              value={answerDrafts[qItem.id] || ''}
                              onChange={(e) =>
                                setAnswerDrafts((prev) => ({
                                  ...prev,
                                  [qItem.id]: e.target.value,
                                }))
                              }
                              maxLength={FIELD_LIMITS.answerMax}
                              placeholder="Write a clear answer (no phone numbers or links)..."
                              className="h-8 text-xs"
                            />
                            <Button
                              type="button"
                              size="sm"
                              disabled={answeringId === qItem.id}
                              onClick={() => void handleAnswerSubmit(qItem)}
                              className="h-8 text-xs shrink-0 cursor-pointer"
                            >
                              {answeringId === qItem.id ? 'Saving...' : 'Reply'}
                            </Button>
                          </div>
                        ) : (
                          <span className="text-[11px] text-muted-foreground block">
                            Awaiting seller reply
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                  {hasMoreQuestions && onLoadMoreQuestions && (
                    <div className="pt-2 border-t border-border">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={loadingMoreQuestions}
                        onClick={onLoadMoreQuestions}
                        className="h-8 text-xs cursor-pointer"
                      >
                        {loadingMoreQuestions ? 'Loading...' : 'Load Older Questions'}
                      </Button>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>

          {/* Right Column: Priority Buyer Module */}
          <div className="lg:col-span-5 lg:sticky lg:top-24 space-y-6">
            <Card className="py-0 gap-0 border border-border ring-0 shadow-none bg-card">
              {/* 1. PRIORITY FIRST: Current Condition + Price */}
              <CardContent className="p-6 space-y-4">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs font-medium text-muted-foreground">
                    <span className="text-foreground font-semibold">
                      {listing.conditionGrade} Condition
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{listing.category}</span>
                    <span aria-hidden="true">·</span>
                    <span>{statusText}</span>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {CONDITION_SUMMARY[listing.conditionGrade]}
                  </p>
                </div>

                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <span className="text-3xl sm:text-4xl font-bold tracking-tight text-foreground tabular-nums font-heading">
                    {formatNaira(listing.price)}
                  </span>
                  {discountPct > 0 && (
                    <span className="text-sm text-muted-foreground tabular-nums">
                      <span className="line-through">
                        {formatNaira(listing.originalRetailPrice)}
                      </span>{' '}
                      · Save {discountPct}%
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2 text-xs text-muted-foreground pt-0.5">
                  <Lock className="h-3.5 w-3.5 text-primary shrink-0" />
                  <span>0% buyer fee · Protected by bexxchange Escrow</span>
                </div>
              </CardContent>

              {/* 2. PRIORITY FIRST: Official Verification Seal */}
              <div
                aria-label="Verification seal"
                className={`px-6 py-4 border-y border-border flex items-start gap-3.5 ${
                  isSealedVerified ? 'bg-accent/55' : 'bg-muted/60'
                }`}
              >
                {isSealedVerified ? (
                  <ShieldCheck className="h-5 w-5 text-primary shrink-0 mt-0.5" />
                ) : listing.status === 'rejected' ? (
                  <AlertCircle className="h-5 w-5 text-destructive shrink-0 mt-0.5" />
                ) : (
                  <Clock className="h-5 w-5 text-amber-700 shrink-0 mt-0.5" />
                )}
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span
                      className={`text-sm font-semibold ${
                        isSealedVerified
                          ? 'text-primary'
                          : listing.status === 'rejected'
                          ? 'text-destructive'
                          : 'text-foreground'
                      }`}
                    >
                      {isSealedVerified
                        ? 'Admin Verification Seal'
                        : listing.status === 'rejected'
                        ? 'Revision Requested Before Verification'
                        : 'Pending Manual Verification'}
                    </span>
                    <span aria-hidden="true" className="text-muted-foreground text-xs">
                      ·
                    </span>
                    {checklistItems.length > 0 ? (
                      <span className="text-xs font-sans tabular-nums text-foreground">
                        {passedCheckCount}/{checklistItems.length} checks passed
                      </span>
                    ) : (
                      <span className="text-xs text-muted-foreground">
                        Awaiting tailored inspection checks
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground leading-relaxed">
                    {isSealedVerified
                      ? `Inspected in person by ${
                          listing.inspectorName || 'Campus Review Staff'
                        }. Condition and accessories match photos.`
                      : listing.status === 'rejected'
                      ? 'Seller must resolve inspector feedback before this item receives a verification seal.'
                      : 'Awaiting manual inspection at the campus verification desk before publication.'}
                  </p>
                </div>
              </div>

              {/* 3. Descriptive Text + Fulfillment & Escrow Checkout */}
              <CardContent className="p-6 space-y-5">
                <div className="space-y-2.5">
                  <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-foreground leading-snug">
                    {listing.title}
                  </h1>
                  <p className="text-sm sm:text-[15px] text-foreground/90 leading-relaxed">
                    {listing.shortSummary}
                  </p>
                </div>

                {/* Fulfillment Summary & Escrow Controls */}
                <div className="space-y-3 pt-1">
                  <div className="space-y-2 text-xs border border-border rounded-lg p-3.5 bg-muted/30">
                    <div className="flex items-start gap-2.5 text-foreground">
                      <MapPin className="h-4 w-4 text-primary shrink-0 mt-0.5" />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold">Campus Hub Pickup</span>
                          <span className="font-heading font-bold text-primary">Free</span>
                        </div>
                        <span className="block text-muted-foreground mt-0.5">
                          {displayPickupLocation}
                        </span>
                      </div>
                    </div>

                    {canDeliver && (
                      <div className="flex items-start gap-2.5 text-foreground pt-2 border-t border-border">
                        <Truck className="h-4 w-4 text-primary shrink-0 mt-0.5" />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold">Optional Local Delivery</span>
                            <span className="font-heading font-bold tabular-nums">
                              +{formatNaira(deliveryFee)}
                            </span>
                          </div>
                          <span className="block text-muted-foreground mt-0.5">
                            Dispatched after campus verification; confirm with 6-digit PIN
                          </span>
                        </div>
                      </div>
                    )}
                  </div>

                  {listing.status === 'verified' && !isSeller && (
                    <Button
                      type="button"
                      onClick={handleBuyClick}
                      className="w-full h-11 font-medium cursor-pointer"
                    >
                      {user
                        ? listing.isPreviewOnly
                          ? 'Sign in as admin to sync & buy'
                          : 'Buy Safely via Escrow'
                        : 'Sign In to Buy Safely'}
                    </Button>
                  )}

                  {listing.status === 'verified' && isSeller && (
                    <div className="text-xs text-muted-foreground bg-muted rounded-md p-3 flex items-center gap-2">
                      <AlertCircle className="h-4 w-4 shrink-0" />
                      <span>
                        This is your active verified listing. Buyers can lock it in escrow for hub pickup or local delivery.
                      </span>
                    </div>
                  )}

                  {listing.status === 'pending_review' && isAdmin && onOpenInspectionDesk && (
                    <Button
                      type="button"
                      variant="outline"
                      onClick={onOpenInspectionDesk}
                      className="w-full h-10 text-sm cursor-pointer"
                    >
                      Review in Admin Inspection Desk
                    </Button>
                  )}

                  {listing.status === 'reserved' && (isBuyer || isSeller || isAdmin) && (
                    <div className="space-y-3 pt-1">
                      <div className="text-xs font-medium text-foreground bg-accent/60 rounded-md p-3 flex items-start gap-2">
                        <Clock className="h-4 w-4 text-primary shrink-0 mt-0.5" />
                        <span>
                          {activeOrder?.escrowStatus
                            ? `Escrow active (${activeOrder.escrowStatus.replace(/_/g, ' ')}) for ${
                                activeOrder.fulfillmentMethod === 'local_delivery'
                                  ? activeOrder.deliveryAddress || 'local delivery'
                                  : listing.pickupLocation
                              }.`
                            : `Reserved by ${listing.buyerName || 'Student Buyer'} for handoff at ${
                                listing.pickupLocation
                              }.`}
                        </span>
                      </div>

                      {activeOrder?.escrowStatus ? (
                        onOpenActivity && (
                          <Button
                            type="button"
                            variant="outline"
                            onClick={onOpenActivity}
                            className="w-full h-10 text-xs font-medium cursor-pointer"
                          >
                            {isBuyer
                              ? 'View 6-Digit Handoff PIN & Escrow Timeline in My Activity'
                              : 'Track Escrow Status in My Activity'}
                          </Button>
                        )
                      ) : (
                        <div className="grid grid-cols-2 gap-2.5">
                          <Button
                            type="button"
                            onClick={handleCompleteClick}
                            disabled={submitting}
                            className="h-10 text-xs font-medium cursor-pointer"
                          >
                            Confirm Handoff
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            onClick={handleCancelClick}
                            disabled={submitting}
                            className="h-10 text-xs font-medium cursor-pointer"
                          >
                            Release Hold
                          </Button>
                        </div>
                      )}
                    </div>
                  )}

                  {listing.status === 'reserved' && !isBuyer && !isSeller && !isAdmin && (
                    <div className="text-xs text-muted-foreground bg-muted rounded-md p-3">
                      Currently locked in escrow by another student.
                    </div>
                  )}

                  {listing.status === 'sold' && (
                    <div className="text-xs font-medium text-muted-foreground bg-muted rounded-md p-3">
                      Sale completed and verified at handoff.
                    </div>
                  )}
                </div>

                <Separator />

                {/* 4. Seller Information */}
                <div className="space-y-2.5">
                  <h2 className="text-sm font-semibold text-foreground">
                    Seller Information
                  </h2>
                  <dl className="divide-y divide-border text-sm">
                    <div className="py-2 flex items-center justify-between gap-4">
                      <dt className="text-muted-foreground inline-flex items-center gap-1.5">
                        <UserIcon className="h-3.5 w-3.5 shrink-0" />
                        <span>Seller</span>
                      </dt>
                      <dd className="font-medium text-foreground text-right">
                        {listing.sellerName}
                      </dd>
                    </div>
                    <div className="py-2 flex items-center justify-between gap-4">
                      <dt className="text-muted-foreground">Pickup zone</dt>
                      <dd className="font-medium text-foreground text-right truncate max-w-[65%]">
                        {displayPickupLocation}
                      </dd>
                    </div>
                    <div className="py-2 flex items-center justify-between gap-4">
                      <dt className="text-muted-foreground">Verified by</dt>
                      <dd className="font-medium text-foreground text-right">
                        {listing.inspectorName || 'Pending assignment'}
                      </dd>
                    </div>
                  </dl>
                </div>

                <Separator />

                {/* 5. Long Details Hidden Inside Collapsible Details */}
                <Accordion multiple className="w-full">
                  <AccordionItem value="full-description" className="border-border">
                    <AccordionTrigger className="text-sm font-semibold text-foreground py-3 hover:no-underline cursor-pointer">
                      Full Description & Specifications
                    </AccordionTrigger>
                    <AccordionContent className="text-sm text-foreground/90 leading-relaxed whitespace-pre-line pb-4">
                      {listing.fullDetails}
                    </AccordionContent>
                  </AccordionItem>

                  <AccordionItem value="verification-checklist" className="border-b-0">
                    <AccordionTrigger className="text-sm font-semibold text-foreground py-3 hover:no-underline cursor-pointer">
                      Verification Checklist & Inspector Notes
                    </AccordionTrigger>
                    <AccordionContent className="space-y-4 pb-2">
                      {checklistItems.length === 0 ? (
                        <p className="text-xs text-muted-foreground py-2 border-y border-border">
                          Product-specific verification checks will appear once the campus inspector reviews this item.
                        </p>
                      ) : (
                        <ul className="divide-y divide-border border-y border-border">
                          {checklistItems.map((check) => (
                            <li
                              key={check.id}
                              className="py-2.5 flex items-start justify-between gap-3 text-xs"
                            >
                              <div className="space-y-0.5 min-w-0">
                                <span className="text-foreground font-medium block">
                                  {check.label}
                                </span>
                                {check.guidance && (
                                  <span className="text-[11px] text-muted-foreground block leading-relaxed">
                                    {check.guidance}
                                  </span>
                                )}
                              </div>
                              <span
                                className={`inline-flex items-center gap-1 font-medium shrink-0 mt-0.5 ${
                                  check.passed ? 'text-primary' : 'text-muted-foreground'
                                }`}
                              >
                                {check.passed ? (
                                  <>
                                    <CheckCircle2 className="h-3.5 w-3.5" />
                                    <span>Verified</span>
                                  </>
                                ) : (
                                  <>
                                    <Clock className="h-3.5 w-3.5" />
                                    <span>Pending</span>
                                  </>
                                )}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}

                      <div className="space-y-1 text-sm leading-relaxed">
                        <div className="text-xs font-medium text-muted-foreground">
                          Inspector notes · {listing.inspectorName || 'Pending assignment'}
                        </div>
                        <p className="text-foreground/90">
                          {listing.inspectionNotes ||
                            'Awaiting manual inspection at the campus verification desk.'}
                        </p>
                      </div>
                    </AccordionContent>
                  </AccordionItem>
                </Accordion>
              </CardContent>
            </Card>
          </div>
        </div>
      </div>

      {/* Compact Mobile Bottom Action Bar (<= 15% mobile viewport cap) */}
      {showMobileActionBar && (
        <div className="md:hidden fixed bottom-0 inset-x-0 z-30 bg-card/95 backdrop-blur-sm border-t border-border px-4 py-2.5">
          <div className="flex items-center justify-between gap-4">
            <div className="min-w-0">
              <div className="flex items-baseline gap-2">
                <span className="text-lg font-bold font-heading tabular-nums text-foreground">
                  {formatNaira(listing.price)}
                </span>
                <span className="text-xs font-medium text-primary truncate">
                  {listing.conditionGrade} · Escrow
                </span>
              </div>
            </div>
            <Button
              type="button"
              onClick={handleBuyClick}
              className="h-11 px-5 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
            >
              {user ? 'Buy via Escrow' : 'Sign In to Buy'}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
