import React from 'react';
import type { User } from 'firebase/auth';
import {
  AlertCircle,
  Building2,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Database,
  KeyRound,
  ListChecks,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Truck,
  X,
  XCircle,
} from 'lucide-react';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Textarea } from '../../components/ui/textarea';
import { Label } from '../../components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../components/ui/table';
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '../../components/ui/accordion';
import { ProductImage } from './ProductImage';
import { EscrowStatusLabel } from './MyActivityView';
import { getBearerHeaders } from '../lib/escrowApi';
import {
  BOOTSTRAPPED_ADMIN_EMAIL,
  CONDITION_OPTIONS,
  FIELD_LIMITS,
  formatNaira,
  getEscrowOverdueInfo,
  normalizeChecklist,
  normalizeHostileText,
  type ConditionGrade,
  type InspectionChecklist,
  type Listing,
  type Order,
  type SellerPayoutProfile,
  type VerificationCheckItem,
} from '../types/marketplace';

export type AdminListingTab = 'pending_review' | 'verified' | 'rejected' | 'all';
export type AdminEscrowTab = 'active' | 'overdue' | 'disputed' | 'settled' | 'all';

export interface AdminServerCounts {
  pending: number;
  verified: number;
  rejected: number;
  activeEscrow: number;
  disputedEscrow: number;
  settledEscrow: number;
}

interface AdminReviewViewProps {
  user: User | null;
  isAdmin: boolean;
  listings: Listing[];
  orders: Order[];
  sellerPayouts: Record<string, SellerPayoutProfile>;
  listingGalleryCache: Record<string, string[]>;
  mediaLoadingId: string | null;
  showingPreviewCatalog: boolean;
  filterTab: AdminListingTab;
  onFilterTabChange: (tab: AdminListingTab) => void;
  escrowTab: AdminEscrowTab;
  onEscrowTabChange: (tab: AdminEscrowTab) => void;
  counts?: AdminServerCounts;
  listingsHasMore?: boolean;
  listingsLoadingMore?: boolean;
  onLoadMoreListings?: () => void;
  ordersHasMore?: boolean;
  ordersLoadingMore?: boolean;
  onLoadMoreOrders?: () => void;
  refreshingQueues?: boolean;
  onRefreshQueues?: () => void;
  onInspectListing?: (listing: Listing) => void;
  onSelectOrder?: (order: Order) => void;
  onSignIn: () => void;
  onSeedCatalog: () => Promise<void>;
  onApproveListing: (
    listing: Listing,
    payload: {
      conditionGrade: ConditionGrade;
      inspectionNotes: string;
      inspectionChecklist: InspectionChecklist;
    }
  ) => Promise<void>;
  onRejectListing: (
    listing: Listing,
    payload: {
      inspectionNotes: string;
      inspectionChecklist: InspectionChecklist;
    }
  ) => Promise<void>;
  onUpdateEscrowStage: (
    order: Order,
    nextStage: 'ready_for_pickup' | 'out_for_delivery'
  ) => Promise<void>;
  onReleaseEscrow: (
    order: Order,
    enteredPin: string,
    bypassPinForDispute?: boolean
  ) => Promise<void>;
  onRefundDispute: (order: Order, resolutionNote: string) => Promise<void>;
}

export function AdminReviewView({
  user,
  isAdmin,
  listings,
  orders,
  sellerPayouts,
  listingGalleryCache,
  mediaLoadingId,
  showingPreviewCatalog,
  filterTab,
  onFilterTabChange,
  escrowTab,
  onEscrowTabChange,
  counts,
  listingsHasMore,
  listingsLoadingMore,
  onLoadMoreListings,
  ordersHasMore,
  ordersLoadingMore,
  onLoadMoreOrders,
  refreshingQueues,
  onRefreshQueues,
  onInspectListing,
  onSelectOrder,
  onSignIn,
  onSeedCatalog,
  onApproveListing,
  onRejectListing,
  onUpdateEscrowStage,
  onReleaseEscrow,
  onRefundDispute,
}: AdminReviewViewProps) {
  const [deskMode, setDeskMode] = React.useState<'verification' | 'escrow'>(
    'verification'
  );
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [activePhotoIndex, setActivePhotoIndex] = React.useState(0);
  const [condition, setCondition] = React.useState<ConditionGrade>('Excellent');
  const [notes, setNotes] = React.useState('');
  const [checklist, setChecklist] = React.useState<VerificationCheckItem[]>([]);
  const [generatingChecks, setGeneratingChecks] = React.useState(false);
  const [checklistError, setChecklistError] = React.useState('');
  const [customCheckLabel, setCustomCheckLabel] = React.useState('');
  const [submitting, setSubmitting] = React.useState(false);
  const [seeding, setSeeding] = React.useState(false);
  const [formError, setFormError] = React.useState('');
  const requestSeqRef = React.useRef(0);
  const abortControllerRef = React.useRef<AbortController | null>(null);

  // Escrow desk state
  const [selectedOrderId, setSelectedOrderId] = React.useState<string | null>(null);
  const [pinInput, setPinInput] = React.useState('');
  const [resolutionNote, setResolutionNote] = React.useState('');
  const [escrowError, setEscrowError] = React.useState('');
  const [escrowBusy, setEscrowBusy] = React.useState(false);

  const pendingItems = React.useMemo(
    () => listings.filter((l) => l.status === 'pending_review'),
    [listings]
  );
  const verifiedItems = React.useMemo(
    () => listings.filter((l) => l.status === 'verified'),
    [listings]
  );
  const rejectedItems = React.useMemo(
    () => listings.filter((l) => l.status === 'rejected'),
    [listings]
  );

  const filteredQueue = React.useMemo(() => {
    if (filterTab === 'all') return listings;
    return listings.filter((l) => l.status === filterTab);
  }, [listings, filterTab]);

  const selectedListing = React.useMemo(() => {
    if (selectedId) {
      const found = listings.find((l) => l.id === selectedId);
      if (found) return found;
    }
    return filteredQueue[0] ?? null;
  }, [listings, filteredQueue, selectedId]);

  // Escrow orders
  const escrowOrders = React.useMemo(
    () => orders.filter((o) => Boolean(o.escrowStatus)),
    [orders]
  );

  const activeEscrowOrders = React.useMemo(
    () =>
      escrowOrders.filter((o) =>
        ['funded', 'ready_for_pickup', 'out_for_delivery', 'handoff_confirmed'].includes(
          o.escrowStatus || ''
        )
      ),
    [escrowOrders]
  );

  const overdueEscrowOrders = React.useMemo(
    () => activeEscrowOrders.filter((o) => getEscrowOverdueInfo(o).isOverdue),
    [activeEscrowOrders]
  );

  const disputedOrders = React.useMemo(
    () => escrowOrders.filter((o) => o.escrowStatus === 'disputed'),
    [escrowOrders]
  );

  const settledOrders = React.useMemo(
    () =>
      escrowOrders.filter(
        (o) => o.escrowStatus === 'released' || o.escrowStatus === 'refunded'
      ),
    [escrowOrders]
  );

  const totalHeldAmount = React.useMemo(
    () =>
      [...activeEscrowOrders, ...disputedOrders].reduce(
        (acc, o) => acc + (o.price || 0),
        0
      ),
    [activeEscrowOrders, disputedOrders]
  );

  const filteredEscrowOrders = React.useMemo(() => {
    switch (escrowTab) {
      case 'active':
        return activeEscrowOrders;
      case 'overdue':
        return overdueEscrowOrders;
      case 'disputed':
        return disputedOrders;
      case 'settled':
        return settledOrders;
      case 'all':
        return escrowOrders;
    }
  }, [
    escrowTab,
    activeEscrowOrders,
    overdueEscrowOrders,
    disputedOrders,
    settledOrders,
    escrowOrders,
  ]);

  const selectedOrder = React.useMemo(() => {
    if (selectedOrderId) {
      const found = escrowOrders.find((o) => o.id === selectedOrderId);
      if (found) return found;
    }
    return filteredEscrowOrders[0] ?? null;
  }, [escrowOrders, filteredEscrowOrders, selectedOrderId]);

  const generateChecklistForListing = React.useCallback(
    async (target: Listing) => {
      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;
      const reqId = ++requestSeqRef.current;

      setGeneratingChecks(true);
      setChecklistError('');

      try {
        const headers = await getBearerHeaders();
        const response = await fetch('/api/verification-checklist', {
          method: 'POST',
          headers,
          signal: controller.signal,
          body: JSON.stringify({
            title: target.title,
            category: target.category,
            conditionGrade: target.conditionGrade,
            shortSummary: target.shortSummary,
            fullDetails: target.fullDetails,
          }),
        });

        const data = (await response.json().catch(() => ({}))) as {
          checks?: unknown;
          error?: string;
        };

        if (reqId !== requestSeqRef.current) return;

        if (!response.ok) {
          setChecklistError(
            data.error ||
              `Checklist generation failed (HTTP ${response.status}).`
          );
          return;
        }

        const parsed = normalizeChecklist(data.checks);
        if (parsed.length === 0) {
          setChecklistError(
            'No valid inspection checks were returned. Retry generation or add checks manually.'
          );
          return;
        }

        setChecklist(parsed);
      } catch (err) {
        if (controller.signal.aborted || reqId !== requestSeqRef.current) {
          return;
        }
        setChecklistError(
          err instanceof Error
            ? err.message
            : 'Unable to reach checklist generator.'
        );
      } finally {
        if (reqId === requestSeqRef.current) {
          setGeneratingChecks(false);
        }
      }
    },
    []
  );

  React.useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  React.useEffect(() => {
    if (!selectedListing) {
      abortControllerRef.current?.abort();
      setChecklist([]);
      setChecklistError('');
      setGeneratingChecks(false);
      return;
    }

    setCondition(selectedListing.conditionGrade ?? 'Excellent');
    setNotes(selectedListing.inspectionNotes || '');
    setActivePhotoIndex(0);
    setCustomCheckLabel('');
    setFormError('');
    setChecklistError('');

    onInspectListing?.(selectedListing);

    const normalized = normalizeChecklist(selectedListing.inspectionChecklist);
    setChecklist(normalized);

    if (
      isAdmin &&
      selectedListing.status === 'pending_review' &&
      normalized.length === 0
    ) {
      void generateChecklistForListing(selectedListing);
    } else {
      abortControllerRef.current?.abort();
      setGeneratingChecks(false);
    }
  }, [selectedListing?.id, isAdmin, generateChecklistForListing, onInspectListing]);

  React.useEffect(() => {
    setPinInput('');
    setResolutionNote('');
    setEscrowError('');
    if (selectedOrder) {
      onSelectOrder?.(selectedOrder);
    }
  }, [selectedOrder?.id, onSelectOrder]);

  if (!user || !isAdmin) {
    return (
      <div className="max-w-3xl mx-auto px-4 sm:px-6 py-16">
        <div className="bg-card border border-border rounded-xl p-8 sm:p-10 space-y-4">
          <div className="flex items-center gap-2.5 text-primary">
            <ClipboardCheck className="h-5 w-5" />
            <span className="text-xs font-semibold uppercase tracking-wide">
              Manual Verification & Escrow Gate
            </span>
          </div>
          <h1 className="text-2xl font-bold text-foreground">
            Admin Inspection Desk Access Required
          </h1>
          <p className="text-sm text-muted-foreground leading-relaxed">
            To protect buyers from inaccurate listings and manage escrow payouts, only verified campus administrators ({BOOTSTRAPPED_ADMIN_EMAIL}) can inspect submissions and release seller funds.
          </p>
          {!user ? (
            <Button type="button" onClick={onSignIn} className="mt-2 cursor-pointer">
              Sign In as Admin
            </Button>
          ) : (
            <p className="text-xs text-muted-foreground pt-2 border-t border-border">
              Currently signed in as <span className="font-medium text-foreground">{user.email}</span> (Student role). Sign out and sign in with the administrator account to review submissions.
            </p>
          )}
        </div>
      </div>
    );
  }

  const passedCount = checklist.filter((c) => c.passed).length;

  const handleToggleCheck = (id: string, checked: boolean) => {
    setChecklist((prev) =>
      prev.map((item) => (item.id === id ? { ...item, passed: checked } : item))
    );
  };

  const handleRemoveCheck = (id: string) => {
    setChecklist((prev) => prev.filter((item) => item.id !== id));
  };

  const handleAddCustomCheck = () => {
    setFormError('');
    const label = normalizeHostileText(customCheckLabel, FIELD_LIMITS.checkLabelMax);
    if (label.length < FIELD_LIMITS.checkLabelMin) {
      setFormError(
        `Custom check must be at least ${FIELD_LIMITS.checkLabelMin} characters.`
      );
      return;
    }
    if (checklist.length >= FIELD_LIMITS.maxChecklistItems) {
      setFormError(
        `Maximum of ${FIELD_LIMITS.maxChecklistItems} inspection checks allowed per item.`
      );
      return;
    }

    const newItem: VerificationCheckItem = {
      id: `chk_custom_${Date.now()}_${checklist.length + 1}`,
      label,
      guidance: '',
      passed: false,
    };
    setChecklist((prev) => [...prev, newItem]);
    setCustomCheckLabel('');
  };

  const handleApprove = async () => {
    if (!selectedListing) return;
    setFormError('');

    if (!sellerPayouts[selectedListing.sellerId]) {
      setFormError(
        'Seller must verify their Nigerian NUBAN bank account in My Activity before this listing can be published.'
      );
      return;
    }

    const sanitizedChecklist = normalizeChecklist(checklist);
    if (sanitizedChecklist.length < 2) {
      setFormError(
        'Generate or add at least 2 product-specific checks before approving this item.'
      );
      return;
    }
    if (!sanitizedChecklist.every((item) => item.passed)) {
      setFormError(
        'Complete all physical inspection checks before approving this product.'
      );
      return;
    }

    const cleanNotes = normalizeHostileText(notes, FIELD_LIMITS.inspectionNotesMax);
    if (cleanNotes.length < 8) {
      setFormError(
        'Enter brief inspection notes (at least 8 characters) confirming quality for buyers.'
      );
      return;
    }

    setSubmitting(true);
    try {
      await onApproveListing(selectedListing, {
        conditionGrade: condition,
        inspectionNotes: cleanNotes,
        inspectionChecklist: sanitizedChecklist,
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleReject = async () => {
    if (!selectedListing) return;
    setFormError('');
    const cleanNotes = normalizeHostileText(notes, FIELD_LIMITS.inspectionNotesMax);
    if (cleanNotes.length < 8) {
      setFormError(
        'Provide clear revision feedback in Inspection Notes before rejecting.'
      );
      return;
    }

    const sanitizedChecklist = normalizeChecklist(checklist);

    setSubmitting(true);
    try {
      await onRejectListing(selectedListing, {
        inspectionNotes: cleanNotes,
        inspectionChecklist: sanitizedChecklist,
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerifyPinAndRelease = async () => {
    if (!selectedOrder) return;
    setEscrowError('');
    const cleanPin = pinInput.replace(/\D/g, '');
    if (cleanPin.length !== 6) {
      setEscrowError("Enter the buyer's 6-digit handoff PIN to release funds.");
      return;
    }
    setEscrowBusy(true);
    try {
      await onReleaseEscrow(selectedOrder, cleanPin, false);
      setPinInput('');
    } catch (err) {
      setEscrowError(
        err instanceof Error ? err.message : 'Unable to release escrow payout.'
      );
    } finally {
      setEscrowBusy(false);
    }
  };

  const handleDisputeOverrideRelease = async () => {
    if (!selectedOrder) return;
    setEscrowError('');
    setEscrowBusy(true);
    try {
      await onReleaseEscrow(selectedOrder, '', true);
    } catch (err) {
      setEscrowError(
        err instanceof Error ? err.message : 'Unable to release dispute payout.'
      );
    } finally {
      setEscrowBusy(false);
    }
  };

  const handleDisputeRefund = async () => {
    if (!selectedOrder) return;
    setEscrowError('');
    setEscrowBusy(true);
    try {
      await onRefundDispute(
        selectedOrder,
        normalizeHostileText(resolutionNote, 1000)
      );
      setResolutionNote('');
    } catch (err) {
      setEscrowError(
        err instanceof Error ? err.message : 'Unable to process dispute refund.'
      );
    } finally {
      setEscrowBusy(false);
    }
  };

  const cachedGallery = selectedListing
    ? listingGalleryCache[selectedListing.id]
    : undefined;
  const selectedPhotos =
    cachedGallery && cachedGallery.length > 0
      ? cachedGallery
      : selectedListing?.images?.length
      ? selectedListing.images
      : [''];
  const isSelectedMediaLoading = Boolean(
    selectedListing && mediaLoadingId === selectedListing.id
  );

  const selectedListingSellerPayout = selectedListing
    ? sellerPayouts[selectedListing.sellerId]
    : undefined;

  const selectedSellerPayout = selectedOrder
    ? sellerPayouts[selectedOrder.sellerId]
    : undefined;

  const selectedOrderOverdue = selectedOrder
    ? getEscrowOverdueInfo(selectedOrder)
    : null;

  const pendingTotal = counts?.pending ?? pendingItems.length;
  const verifiedTotal = counts?.verified ?? verifiedItems.length;
  const rejectedTotal = counts?.rejected ?? rejectedItems.length;
  const activeEscrowTotal = counts?.activeEscrow ?? activeEscrowOrders.length;
  const disputedEscrowTotal = counts?.disputedEscrow ?? disputedOrders.length;
  const settledEscrowTotal = counts?.settledEscrow ?? settledOrders.length;

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 pb-4 border-b border-border">
        <div className="space-y-3">
          <div>
            <p className="text-xs font-medium text-primary">
              Quality Assurance & Escrow Console
            </p>
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-foreground mt-1">
              {deskMode === 'verification'
                ? 'Admin Manual Verification Desk'
                : 'Admin Escrow & Payouts Desk'}
            </h1>
            <p className="text-sm text-muted-foreground mt-1">
              {deskMode === 'verification'
                ? 'Inspect submitted student items with tailored verification checks, confirm quality, and assign final condition.'
                : 'Coordinate campus handoffs and local deliveries, verify 6-digit buyer PINs, and release Naira payouts to sellers.'}
            </p>
          </div>

          <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-muted border border-border">
            <button
              type="button"
              onClick={() => setDeskMode('verification')}
              className={`px-3.5 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                deskMode === 'verification'
                  ? 'bg-card text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              Verification Queue ({pendingTotal})
            </button>
            <button
              type="button"
              onClick={() => setDeskMode('escrow')}
              className={`px-3.5 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                deskMode === 'escrow'
                  ? 'bg-card text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              Escrow & Payouts Desk ({activeEscrowTotal + disputedEscrowTotal})
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-6">
          {deskMode === 'verification' ? (
            <div className="flex items-center gap-6 text-sm">
              <div>
                <span className="text-xs text-muted-foreground block">Pending</span>
                <span className="text-xl font-bold font-heading tabular-nums text-amber-700">
                  {pendingTotal}
                </span>
              </div>
              <div>
                <span className="text-xs text-muted-foreground block">Verified</span>
                <span className="text-xl font-bold font-heading tabular-nums text-primary">
                  {verifiedTotal}
                </span>
              </div>
              <div>
                <span className="text-xs text-muted-foreground block">Rejected</span>
                <span className="text-xl font-bold font-heading tabular-nums text-destructive">
                  {rejectedTotal}
                </span>
              </div>
            </div>
          ) : (
            <div className="flex items-center gap-6 text-sm">
              <div>
                <span className="text-xs text-muted-foreground block">Held in Escrow</span>
                <span className="text-xl font-bold font-heading tabular-nums text-foreground">
                  {formatNaira(totalHeldAmount)}
                </span>
              </div>
              <div>
                <span className="text-xs text-muted-foreground block">Active</span>
                <span className="text-xl font-bold font-heading tabular-nums text-primary">
                  {activeEscrowTotal}
                </span>
              </div>
              <div>
                <span className="text-xs text-muted-foreground block">Overdue</span>
                <span className="text-xl font-bold font-heading tabular-nums text-amber-700">
                  {overdueEscrowOrders.length}
                </span>
              </div>
              <div>
                <span className="text-xs text-muted-foreground block">Disputed</span>
                <span className="text-xl font-bold font-heading tabular-nums text-destructive">
                  {disputedEscrowTotal}
                </span>
              </div>
              <div>
                <span className="text-xs text-muted-foreground block">Settled</span>
                <span className="text-xl font-bold font-heading tabular-nums text-muted-foreground">
                  {settledEscrowTotal}
                </span>
              </div>
            </div>
          )}

          {onRefreshQueues && !showingPreviewCatalog && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={refreshingQueues}
              onClick={onRefreshQueues}
              className="gap-1.5 h-9 text-xs cursor-pointer"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${refreshingQueues ? 'animate-spin' : ''}`}
              />
              <span>{refreshingQueues ? 'Refreshing...' : 'Refresh'}</span>
            </Button>
          )}

          {showingPreviewCatalog && (
            <Button
              type="button"
              variant="outline"
              disabled={seeding}
              onClick={async () => {
                setSeeding(true);
                try {
                  await onSeedCatalog();
                } finally {
                  setSeeding(false);
                }
              }}
              className="gap-2 h-9 cursor-pointer"
            >
              <Database className="h-4 w-4" />
              <span>{seeding ? 'Syncing...' : 'Sync Sample Inventory to Firestore'}</span>
            </Button>
          )}
        </div>
      </div>

      {deskMode === 'verification' ? (
        <>
          {/* Queue Filter Tabs */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
            {[
              { id: 'pending_review', label: `Pending Review (${pendingTotal})` },
              { id: 'verified', label: `Verified (${verifiedTotal})` },
              { id: 'rejected', label: `Rejected (${rejectedTotal})` },
              { id: 'all', label: `All (${pendingTotal + verifiedTotal + rejectedTotal})` },
            ].map((tab) => {
              const active = filterTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => onFilterTabChange(tab.id as AdminListingTab)}
                  className={`px-3.5 py-2 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                    active
                      ? 'bg-foreground text-background'
                      : 'bg-card border border-border text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          {/* Split Inspection Workspace */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <div className="lg:col-span-7 bg-card border border-border rounded-xl overflow-hidden">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Item</TableHead>
                    <TableHead className="text-right">Price</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Condition</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredQueue.length === 0 ? (
                    <TableRow>
                      <TableCell
                        colSpan={4}
                        className="h-32 text-center text-sm text-muted-foreground"
                      >
                        No items in this review queue.
                      </TableCell>
                    </TableRow>
                  ) : (
                    filteredQueue.map((item) => {
                      const isSelected = selectedListing?.id === item.id;
                      return (
                        <TableRow
                          key={item.id}
                          onClick={() => setSelectedId(item.id)}
                          className={`cursor-pointer transition-colors ${
                            isSelected ? 'bg-accent/60' : 'hover:bg-muted/60'
                          }`}
                        >
                          <TableCell className="py-3">
                            <div className="font-medium text-foreground line-clamp-1">
                              {item.title}
                            </div>
                            <div className="text-xs text-muted-foreground">
                              {item.sellerName} · {item.category} · {item.pickupLocation}
                            </div>
                          </TableCell>
                          <TableCell className="text-right font-heading font-semibold tabular-nums">
                            {formatNaira(item.price)}
                          </TableCell>
                          <TableCell>
                            {item.status === 'pending_review' && (
                              <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-700 whitespace-nowrap">
                                <Clock className="h-3.5 w-3.5" />
                                Pending
                              </span>
                            )}
                            {item.status === 'verified' && (
                              <span className="inline-flex items-center gap-1 text-xs font-medium text-primary whitespace-nowrap">
                                <ShieldCheck className="h-3.5 w-3.5" />
                                Verified
                              </span>
                            )}
                            {item.status === 'rejected' && (
                              <span className="inline-flex items-center gap-1 text-xs font-medium text-destructive whitespace-nowrap">
                                <XCircle className="h-3.5 w-3.5" />
                                Rejected
                              </span>
                            )}
                            {(item.status === 'reserved' || item.status === 'sold') && (
                              <span className="text-xs font-medium text-muted-foreground capitalize">
                                {item.status}
                              </span>
                            )}
                          </TableCell>
                          <TableCell className="text-xs font-medium whitespace-nowrap">
                            {item.conditionGrade}
                          </TableCell>
                        </TableRow>
                      );
                    })
                  )}
                </TableBody>
              </Table>
              {listingsHasMore && onLoadMoreListings && (
                <div className="p-3 border-t border-border flex justify-center">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={listingsLoadingMore}
                    onClick={onLoadMoreListings}
                    className="h-8 text-xs cursor-pointer"
                  >
                    {listingsLoadingMore ? 'Loading...' : 'Load More Submissions'}
                  </Button>
                </div>
              )}
            </div>

            {/* Right: Manual Inspection Workbench */}
            <div className="lg:col-span-5 bg-card border border-border rounded-xl p-6 space-y-5">
              {!selectedListing ? (
                <div className="py-12 text-center text-sm text-muted-foreground">
                  Select a listing from the queue to inspect its quality and photos.
                </div>
              ) : (
                <>
                  <div className="space-y-3">
                    <div className="aspect-[4/3] w-full rounded-lg overflow-hidden border border-border bg-muted">
                      <ProductImage
                        src={selectedPhotos[activePhotoIndex] ?? selectedPhotos[0] ?? ''}
                        alt={selectedListing.title}
                        category={selectedListing.category}
                        title={selectedListing.title}
                      />
                    </div>
                    {isSelectedMediaLoading && selectedPhotos.length <= 1 ? (
                      <div className="flex items-center gap-2">
                        {Array.from({ length: 3 }).map((_, idx) => (
                          <div
                            key={idx}
                            className="w-14 h-11 rounded-md border border-border bg-muted animate-pulse"
                          />
                        ))}
                      </div>
                    ) : (
                      selectedPhotos.length > 1 && (
                        <div className="flex items-center gap-2 overflow-x-auto pb-1">
                          {selectedPhotos.map((imgSrc, idx) => (
                            <button
                              key={idx}
                              type="button"
                              onClick={() => setActivePhotoIndex(idx)}
                              aria-label={`Inspect photo ${idx + 1}`}
                              className={`w-14 h-11 rounded-md overflow-hidden border shrink-0 cursor-pointer ${
                                idx === activePhotoIndex
                                  ? 'border-primary ring-2 ring-primary/30'
                                  : 'border-border opacity-75 hover:opacity-100'
                              }`}
                            >
                              <ProductImage
                                src={imgSrc}
                                alt={`${selectedListing.title} photo ${idx + 1}`}
                                category={selectedListing.category}
                                title={selectedListing.title}
                              />
                            </button>
                          ))}
                        </div>
                      )
                    )}
                  </div>

                  <div className="space-y-1">
                    <div className="flex items-baseline gap-2">
                      <span className="text-xl font-bold font-heading tabular-nums text-foreground">
                        {formatNaira(selectedListing.price)}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {selectedListing.category} · Claimed {selectedListing.conditionGrade}
                      </span>
                    </div>
                    <h2 className="text-base font-semibold text-foreground leading-snug">
                      {selectedListing.title}
                    </h2>
                    <p className="text-xs text-muted-foreground">
                      Seller: {selectedListing.sellerName} · {selectedListing.pickupLocation}
                    </p>
                  </div>

                  <p className="text-sm text-foreground/90 bg-muted/60 rounded-md p-3">
                    {selectedListing.shortSummary}
                  </p>

                  <Accordion className="border-y border-border">
                    <AccordionItem value="seller-claims" className="border-b-0">
                      <AccordionTrigger className="py-2.5 text-xs font-semibold text-foreground hover:no-underline cursor-pointer">
                        Seller Notes & Specifications
                      </AccordionTrigger>
                      <AccordionContent className="text-xs text-muted-foreground leading-relaxed pb-3 whitespace-pre-line">
                        {selectedListing.fullDetails}
                      </AccordionContent>
                    </AccordionItem>
                  </Accordion>

                  {/* Dynamic Item-Specific Inspection Checklist */}
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="space-y-0.5">
                        <Label className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                          <ListChecks className="h-3.5 w-3.5 text-primary" />
                          <span>Dynamic Inspection Checklist</span>
                        </Label>
                        <p className="text-[11px] text-muted-foreground font-sans tabular-nums">
                          {checklist.length > 0
                            ? `${passedCount}/${checklist.length} checks passed`
                            : 'Tailored to product category and specifications'}
                        </p>
                      </div>

                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={generatingChecks || submitting}
                        onClick={() => void generateChecklistForListing(selectedListing)}
                        className="h-8 text-xs gap-1.5 cursor-pointer shrink-0"
                      >
                        {generatingChecks ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <RefreshCw className="h-3.5 w-3.5" />
                        )}
                        <span>{generatingChecks ? 'Generating...' : 'Regenerate Checks'}</span>
                      </Button>
                    </div>

                    {checklistError && (
                      <div className="flex items-start gap-2 text-xs text-destructive bg-destructive/10 border border-destructive/20 rounded-md p-3">
                        <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                        <span>{checklistError}</span>
                      </div>
                    )}

                    {generatingChecks && checklist.length === 0 ? (
                      <div className="border border-border rounded-md p-4 flex items-center gap-2.5 text-xs text-muted-foreground bg-muted/40">
                        <Loader2 className="h-4 w-4 animate-spin text-primary shrink-0" />
                        <span>
                          Generating tailored inspection checks for {selectedListing.title}...
                        </span>
                      </div>
                    ) : checklist.length === 0 ? (
                      <div className="border border-dashed border-border rounded-md p-4 text-xs text-muted-foreground">
                        No checks loaded yet. Click Regenerate Checks above or add custom checks below.
                      </div>
                    ) : (
                      <div className="border border-border rounded-md divide-y divide-border overflow-hidden">
                        {checklist.map((item) => (
                          <div
                            key={item.id}
                            className="flex items-start gap-2.5 p-2.5 bg-background/50 hover:bg-muted/40 transition-colors"
                          >
                            <label className="flex items-start gap-2.5 flex-1 min-w-0 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={item.passed}
                                onChange={(e) =>
                                  handleToggleCheck(item.id, e.target.checked)
                                }
                                className="h-4 w-4 mt-0.5 accent-[#0A0A0A] rounded cursor-pointer shrink-0"
                              />
                              <div className="space-y-0.5 min-w-0">
                                <span className="text-xs font-medium text-foreground block leading-snug">
                                  {item.label}
                                </span>
                                {item.guidance && (
                                  <span className="text-[11px] text-muted-foreground block leading-relaxed">
                                    {item.guidance}
                                  </span>
                                )}
                              </div>
                            </label>
                            <button
                              type="button"
                              onClick={() => handleRemoveCheck(item.id)}
                              aria-label={`Remove check: ${item.label}`}
                              className="h-6 w-6 rounded flex items-center justify-center text-muted-foreground hover:text-destructive hover:bg-muted transition-colors cursor-pointer shrink-0"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}

                    {checklist.length < FIELD_LIMITS.maxChecklistItems && (
                      <div className="flex items-center gap-2">
                        <Input
                          value={customCheckLabel}
                          onChange={(e) => setCustomCheckLabel(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              handleAddCustomCheck();
                            }
                          }}
                          maxLength={FIELD_LIMITS.checkLabelMax}
                          placeholder="Add custom check (e.g. Verify mattress tag & zipper)"
                          className="h-8 text-xs"
                        />
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={handleAddCustomCheck}
                          className="h-8 text-xs gap-1 shrink-0 cursor-pointer"
                        >
                          <Plus className="h-3.5 w-3.5" />
                          <span>Add</span>
                        </Button>
                      </div>
                    )}
                  </div>

                  {/* Official Condition Assignment */}
                  <div className="space-y-1.5">
                    <Label htmlFor="admin-condition-select" className="text-xs font-semibold">
                      Verified Condition
                    </Label>
                    <Select
                      value={condition}
                      onValueChange={(val) => val && setCondition(val as ConditionGrade)}
                    >
                      <SelectTrigger id="admin-condition-select" className="h-9 text-sm">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {CONDITION_OPTIONS.map((c) => (
                          <SelectItem key={c} value={c}>
                            {c}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  {/* Inspection Notes */}
                  <div className="space-y-1.5">
                    <Label htmlFor="admin-notes" className="text-xs font-semibold">
                      Inspection Notes
                    </Label>
                    <Textarea
                      id="admin-notes"
                      rows={3}
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                      maxLength={FIELD_LIMITS.inspectionNotesMax}
                      placeholder="Document verified condition, measured test results, or why revision is required..."
                    />
                  </div>

                  {/* Pre-Live Seller NUBAN Verification Gate */}
                  <div
                    className={`rounded-md border p-3 text-xs space-y-1 ${
                      selectedListingSellerPayout
                        ? 'bg-muted/40 border-border'
                        : 'bg-amber-50/70 border-amber-200'
                    }`}
                  >
                    <span className="font-semibold text-foreground flex items-center gap-1.5">
                      <Building2 className="h-3.5 w-3.5 text-primary" />
                      <span>Seller NUBAN Payout Gate</span>
                    </span>
                    {selectedListingSellerPayout ? (
                      <p className="text-muted-foreground tabular-nums">
                        Verified: {selectedListingSellerPayout.accountName} ·{' '}
                        {selectedListingSellerPayout.bankName} (
                        {selectedListingSellerPayout.accountNumberMasked})
                      </p>
                    ) : (
                      <p className="text-amber-800 leading-relaxed">
                        Missing verified Nigerian bank account. The seller must link their NUBAN in My Activity before this item can be approved to go live.
                      </p>
                    )}
                  </div>

                  {formError && (
                    <div className="flex items-start gap-2 text-xs text-destructive bg-destructive/10 border border-destructive/20 rounded-md p-3">
                      <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                      <span>{formError}</span>
                    </div>
                  )}

                  {selectedListing.isPreviewOnly ? (
                    <div className="text-xs text-muted-foreground bg-muted rounded-md p-3">
                      Sync the sample inventory into Firestore above to run live approval and rejection actions.
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                      <Button
                        type="button"
                        disabled={
                          submitting ||
                          generatingChecks ||
                          !selectedListingSellerPayout
                        }
                        onClick={handleApprove}
                        className="gap-1.5 h-10 cursor-pointer"
                      >
                        <CheckCircle2 className="h-4 w-4" />
                        <span>Approve & Verify</span>
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={submitting}
                        onClick={handleReject}
                        className="gap-1.5 h-10 text-destructive hover:text-destructive cursor-pointer"
                      >
                        <XCircle className="h-4 w-4" />
                        <span>Reject / Revise</span>
                      </Button>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </>
      ) : (
        <>
          {/* Escrow Filter Tabs */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
            {[
              { id: 'active', label: `Active Escrow (${activeEscrowTotal})` },
              { id: 'overdue', label: `Overdue (${overdueEscrowOrders.length})` },
              { id: 'disputed', label: `Disputed (${disputedEscrowTotal})` },
              { id: 'settled', label: `Settled (${settledEscrowTotal})` },
              { id: 'all', label: `All Escrow (${activeEscrowTotal + disputedEscrowTotal + settledEscrowTotal})` },
            ].map((tab) => {
              const active = escrowTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => onEscrowTabChange(tab.id as AdminEscrowTab)}
                  className={`px-3.5 py-2 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                    active
                      ? 'bg-foreground text-background'
                      : 'bg-card border border-border text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          {/* Split Escrow & Payouts Workspace */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <div className="lg:col-span-7 bg-card border border-border rounded-xl overflow-hidden">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Item & Parties</TableHead>
                    <TableHead>Fulfillment</TableHead>
                    <TableHead className="text-right">Net Payout</TableHead>
                    <TableHead>Escrow Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredEscrowOrders.length === 0 ? (
                    <TableRow>
                      <TableCell
                        colSpan={4}
                        className="h-32 text-center text-sm text-muted-foreground"
                      >
                        No escrow orders in this filter.
                      </TableCell>
                    </TableRow>
                  ) : (
                    filteredEscrowOrders.map((order) => {
                      const isSelected = selectedOrder?.id === order.id;
                      const rowOverdue = getEscrowOverdueInfo(order);
                      return (
                        <TableRow
                          key={order.id}
                          onClick={() => setSelectedOrderId(order.id)}
                          className={`cursor-pointer transition-colors ${
                            isSelected ? 'bg-accent/60' : 'hover:bg-muted/60'
                          }`}
                        >
                          <TableCell className="py-3">
                            <div className="font-medium text-foreground line-clamp-1">
                              {order.listingTitle}
                            </div>
                            <div className="text-xs text-muted-foreground">
                              Buyer: {order.buyerName} · Seller: {order.sellerName}
                            </div>
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                            {order.fulfillmentMethod === 'local_delivery'
                              ? 'Local Delivery'
                              : 'Hub Pickup'}
                          </TableCell>
                          <TableCell className="text-right font-heading font-semibold tabular-nums">
                            {formatNaira(order.netSellerPayout ?? order.price)}
                          </TableCell>
                          <TableCell>
                            <div className="space-y-0.5">
                              {order.escrowStatus && (
                                <EscrowStatusLabel status={order.escrowStatus} />
                              )}
                              {rowOverdue.isOverdue && (
                                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-700 whitespace-nowrap">
                                  <Clock className="h-3 w-3" />
                                  Overdue
                                </span>
                              )}
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })
                  )}
                </TableBody>
              </Table>
              {ordersHasMore && onLoadMoreOrders && (
                <div className="p-3 border-t border-border flex justify-center">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={ordersLoadingMore}
                    onClick={onLoadMoreOrders}
                    className="h-8 text-xs cursor-pointer"
                  >
                    {ordersLoadingMore ? 'Loading...' : 'Load More Escrow Orders'}
                  </Button>
                </div>
              )}
            </div>

            {/* Right: Escrow Verification & Payout Workbench */}
            <div className="lg:col-span-5 bg-card border border-border rounded-xl p-6 space-y-5">
              {!selectedOrder || !selectedOrder.escrowStatus ? (
                <div className="py-12 text-center text-sm text-muted-foreground">
                  Select an escrow order from the ledger to inspect fulfillment, verify the buyer&apos;s PIN, or settle a dispute.
                </div>
              ) : (
                <>
                  <div className="space-y-1.5 pb-4 border-b border-border">
                    <div className="flex items-center justify-between gap-2">
                      <EscrowStatusLabel status={selectedOrder.escrowStatus} />
                      <span className="text-[11px] font-sans tabular-nums text-muted-foreground">
                        {selectedOrder.paymentReference || selectedOrder.id}
                      </span>
                    </div>
                    <h2 className="text-base font-semibold text-foreground leading-snug">
                      {selectedOrder.listingTitle}
                    </h2>
                    <p className="text-xs text-muted-foreground">
                      Buyer: {selectedOrder.buyerName} · Seller: {selectedOrder.sellerName}
                    </p>
                  </div>

                  {/* Financial Breakdown */}
                  <div className="space-y-2 text-xs border-b border-border pb-4">
                    <div className="flex items-center justify-between">
                      <span className="text-muted-foreground">Item price</span>
                      <span className="font-heading tabular-nums text-foreground">
                        {formatNaira(selectedOrder.itemAmount ?? selectedOrder.price)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-muted-foreground">Local delivery fee</span>
                      <span className="font-heading tabular-nums text-foreground">
                        {formatNaira(selectedOrder.deliveryFee ?? 0)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-muted-foreground">Total collected into escrow</span>
                      <span className="font-heading font-semibold tabular-nums text-foreground">
                        {formatNaira(selectedOrder.price)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-muted-foreground">Seller commission (5%)</span>
                      <span className="font-heading tabular-nums text-muted-foreground">
                        -{formatNaira(selectedOrder.sellerCommission ?? 0)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between pt-1.5 border-t border-border text-sm font-semibold">
                      <span className="text-foreground">Net seller payout</span>
                      <span className="font-heading font-bold tabular-nums text-primary">
                        {formatNaira(selectedOrder.netSellerPayout ?? selectedOrder.price)}
                      </span>
                    </div>
                  </div>

                  {/* Fulfillment & Seller Payout Account */}
                  <div className="space-y-3 text-xs">
                    <div className="bg-muted/40 rounded-lg p-3 space-y-1">
                      <span className="font-semibold text-foreground flex items-center gap-1.5">
                        {selectedOrder.fulfillmentMethod === 'local_delivery' ? (
                          <Truck className="h-3.5 w-3.5 text-primary" />
                        ) : (
                          <Lock className="h-3.5 w-3.5 text-primary" />
                        )}
                        {selectedOrder.fulfillmentMethod === 'local_delivery'
                          ? 'Local Courier Delivery'
                          : 'Campus Verification Hub Pickup'}
                      </span>
                      <p className="text-muted-foreground">
                        {selectedOrder.fulfillmentMethod === 'local_delivery'
                          ? `Deliver to: ${selectedOrder.deliveryAddress || 'Address pending'} (Origin: ${selectedOrder.pickupLocation})`
                          : `Hub Location: ${selectedOrder.pickupLocation} · ${selectedOrder.meetupWindow}`}
                      </p>
                    </div>

                    <div className="bg-muted/40 rounded-lg p-3 space-y-1">
                      <span className="font-semibold text-foreground flex items-center gap-1.5">
                        <Building2 className="h-3.5 w-3.5 text-primary" />
                        Seller Payout Destination
                      </span>
                      {selectedSellerPayout ? (
                        <p className="text-muted-foreground tabular-nums">
                          {selectedSellerPayout.accountName} · {selectedSellerPayout.bankName} ({selectedSellerPayout.accountNumberMasked})
                        </p>
                      ) : (
                        <p className="text-amber-700">
                          Seller has not saved a NUBAN account yet. Live Paystack transfers require a linked bank account; Test Escrow Mode can still record payout settlement.
                        </p>
                      )}
                    </div>
                  </div>

                  {/* Stage progression */}
                  {selectedOrder.escrowStatus === 'funded' && (
                    <Button
                      type="button"
                      variant="outline"
                      disabled={escrowBusy}
                      onClick={async () => {
                        setEscrowError('');
                        setEscrowBusy(true);
                        try {
                          await onUpdateEscrowStage(
                            selectedOrder,
                            selectedOrder.fulfillmentMethod === 'local_delivery'
                              ? 'out_for_delivery'
                              : 'ready_for_pickup'
                          );
                        } finally {
                          setEscrowBusy(false);
                        }
                      }}
                      className="w-full h-9 text-xs cursor-pointer"
                    >
                      {selectedOrder.fulfillmentMethod === 'local_delivery'
                        ? 'Mark Dispatched with Local Rider'
                        : 'Mark Item Ready at Campus Hub'}
                    </Button>
                  )}

                  {/* Buyer Handoff PIN Verification & Payout Release */}
                  {['funded', 'ready_for_pickup', 'out_for_delivery', 'handoff_confirmed'].includes(
                    selectedOrder.escrowStatus
                  ) && (
                    <div className="border-t border-border pt-4 space-y-3">
                      <div className="space-y-1">
                        <Label
                          htmlFor="admin-escrow-pin"
                          className="text-xs font-semibold flex items-center gap-1.5"
                        >
                          <KeyRound className="h-3.5 w-3.5 text-primary" />
                          <span>Verify Buyer&apos;s 6-Digit Handoff PIN</span>
                        </Label>
                        <p className="text-[11px] text-muted-foreground">
                          Enter the 6-digit PIN provided by the buyer after inspecting the item to trigger seller payout.
                        </p>
                      </div>

                      <div className="flex items-center gap-2">
                        <Input
                          id="admin-escrow-pin"
                          value={pinInput}
                          onChange={(e) =>
                            setPinInput(e.target.value.replace(/\D/g, '').slice(0, 6))
                          }
                          inputMode="numeric"
                          maxLength={6}
                          placeholder="000000"
                          className="h-10 text-center font-heading font-bold text-base tracking-[0.25em] tabular-nums"
                        />
                        <Button
                          type="button"
                          disabled={escrowBusy || pinInput.length !== 6}
                          onClick={() => void handleVerifyPinAndRelease()}
                          className="h-10 px-4 text-xs shrink-0 gap-1.5 cursor-pointer"
                        >
                          {escrowBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                          <span>Release Payout</span>
                        </Button>
                      </div>
                    </div>
                  )}

                  {/* Dispute or Overdue Admin Intervention Panel */}
                  {(selectedOrder.escrowStatus === 'disputed' ||
                    selectedOrderOverdue?.isOverdue) && (
                    <div className="border-t border-border pt-4 space-y-3">
                      {selectedOrder.escrowStatus === 'disputed' ? (
                        <div className="bg-destructive/5 border border-destructive/20 rounded-md p-3 text-xs space-y-1">
                          <span className="font-semibold text-destructive flex items-center gap-1.5">
                            <ShieldAlert className="h-3.5 w-3.5" />
                            Dispute Frozen: {selectedOrder.disputeReason}
                          </span>
                          <p className="text-foreground/80">{selectedOrder.disputeNotes}</p>
                        </div>
                      ) : (
                        <div className="bg-amber-50/70 border border-amber-200 rounded-md p-3 text-xs space-y-1">
                          <span className="font-semibold text-amber-800 flex items-center gap-1.5">
                            <Clock className="h-3.5 w-3.5" />
                            Overdue Handoff Alert ({selectedOrderOverdue?.hoursElapsed}h)
                          </span>
                          <p className="text-amber-900/90 leading-relaxed">
                            {selectedOrderOverdue?.reason}
                          </p>
                        </div>
                      )}

                      <div className="space-y-1.5">
                        <Label htmlFor="admin-dispute-note" className="text-xs font-semibold">
                          Resolution Note
                        </Label>
                        <Textarea
                          id="admin-dispute-note"
                          rows={2}
                          value={resolutionNote}
                          onChange={(e) => setResolutionNote(e.target.value)}
                          placeholder="Record admin inspection outcome for buyer refund or seller release..."
                        />
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          disabled={escrowBusy}
                          onClick={() => void handleDisputeRefund()}
                          className="h-9 text-xs text-destructive hover:text-destructive cursor-pointer"
                        >
                          Refund Buyer & Re-list
                        </Button>
                        <Button
                          type="button"
                          disabled={escrowBusy}
                          onClick={() => void handleDisputeOverrideRelease()}
                          className="h-9 text-xs cursor-pointer"
                        >
                          Resolve & Release Payout
                        </Button>
                      </div>
                    </div>
                  )}

                  {selectedOrder.escrowStatus === 'released' && (
                    <div className="bg-accent/50 border border-border rounded-md p-3 text-xs space-y-1">
                      <span className="font-semibold text-primary flex items-center gap-1.5">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        Seller Payout Released
                      </span>
                      <p className="text-muted-foreground tabular-nums">
                        Transfer Reference: {selectedOrder.transferReference || 'Recorded'}
                      </p>
                    </div>
                  )}

                  {selectedOrder.escrowStatus === 'refunded' && (
                    <div className="bg-muted rounded-md p-3 text-xs text-muted-foreground space-y-1">
                      <p className="font-medium text-foreground">
                        Order refunded to buyer and listing returned to Verified marketplace inventory.
                      </p>
                      {selectedOrder.refundReference && (
                        <p className="tabular-nums">
                          Refund Reference: {selectedOrder.refundReference}
                        </p>
                      )}
                    </div>
                  )}

                  {escrowError && (
                    <div className="flex items-start gap-2 text-xs text-destructive bg-destructive/10 border border-destructive/20 rounded-md p-3">
                      <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                      <span>{escrowError}</span>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
