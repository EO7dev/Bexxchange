import React from 'react';
import { APIProvider } from '@vis.gl/react-google-maps';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  collection,
  doc,
  documentId,
  getCountFromServer,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  startAfter,
  updateDoc,
  where,
  writeBatch,
  type QueryConstraint,
  type QueryDocumentSnapshot,
} from 'firebase/firestore';
import { Toaster, toast } from 'sonner';
import {
  auth,
  db,
  OperationType,
  handleFirestoreError,
  isFirestoreOfflineError,
  signInWithGoogle,
  signOutAccount,
  testFirestoreConnection,
} from './lib/firebase';
import {
  refundEscrowPayment,
  releaseEscrowPayout,
  resolveSellerBankAccount,
  transitionEscrowOrder,
  verifyEscrowPayment,
} from './lib/escrowApi';
import { createCompactThumbnail } from './lib/imageUpload';
import { SEED_LISTINGS } from './data/seedCatalog';
import {
  BOOTSTRAPPED_ADMIN_EMAIL,
  ESCROW_FEES,
  calculateEscrowAmounts,
  getTimestampMillis,
  type ConditionGrade,
  type InspectionChecklist,
  type Listing,
  type ListingCategory,
  type ListingQuestion,
  type Order,
  type SellerPayoutProfile,
} from './types/marketplace';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Navbar, type ActiveRoute } from './components/Navbar';
import { MarketplaceView } from './components/MarketplaceView';
import { ProductDetailPage } from './components/ProductDetailPage';
import { SellItemView } from './components/SellItemView';
import { MyActivityView } from './components/MyActivityView';
import {
  AdminReviewView,
  type AdminEscrowTab,
  type AdminListingTab,
  type AdminServerCounts,
} from './components/AdminReviewView';
import {
  EscrowCheckoutSheet,
  clearPendingPaystackCheckout,
  readPendingPaystackCheckout,
  type FinalizeEscrowOrderPayload,
  type ResumedEscrowReceipt,
} from './components/EscrowCheckoutSheet';

const GOOGLE_MAPS_API_KEY = import.meta.env.VITE_GOOGLE_MAPS_API_KEY ?? '';

function formatShortHandle(user: User): string {
  const raw = user.displayName?.trim() || user.email?.split('@')[0] || 'Student';
  const parts = raw.split(/\s+/);
  if (parts.length >= 2) {
    return `${parts[0]} ${parts[1][0].toUpperCase()}.`.slice(0, 50);
  }
  return raw.slice(0, 50);
}

function generateDocId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now()}_${rand}`.replace(/[^a-zA-Z0-9_-]/g, '');
}

function MarketplaceApp() {
  const [user, setUser] = React.useState<User | null>(null);
  const [authReady, setAuthReady] = React.useState(false);
  const [isAdminDoc, setIsAdminDoc] = React.useState(false);
  const [activeRoute, setActiveRoute] = React.useState<ActiveRoute>('marketplace');
  const [mapsQuotaExceeded, setMapsQuotaExceeded] = React.useState(false);
  const [firestoreOffline, setFirestoreOffline] = React.useState(false);
  const [retryingConnection, setRetryingConnection] = React.useState(false);
  const [fatalError, setFatalError] = React.useState<Error | null>(null);

  if (fatalError) {
    throw fatalError;
  }

  const reportFirestoreError = React.useCallback(
    (
      err: unknown,
      operationType: OperationType,
      path: string | null,
      options?: { notifyUser?: boolean; fatal?: boolean }
    ) => {
      if (isFirestoreOfflineError(err)) {
        setFirestoreOffline(true);
        if (options?.notifyUser) {
          toast.error('Cloud Firestore is currently offline. Check your connection and try again.');
        }
        return;
      }
      try {
        handleFirestoreError(err, operationType, path);
      } catch (wrapped) {
        const errorObj =
          wrapped instanceof Error ? wrapped : new Error(String(wrapped));
        if (options?.fatal !== false) {
          setFatalError(errorObj);
        } else if (options?.notifyUser) {
          toast.error('Database permission or validation check failed.');
        }
      }
    },
    []
  );

const CATALOG_PAGE_SIZE = 24;
const ADMIN_PAGE_SIZE = 25;
const USER_LISTENER_LIMIT = 30;
const QUESTIONS_PAGE_SIZE = 25;

  const [publicListings, setPublicListings] = React.useState<Listing[]>([]);
  const [catalogCategory, setCatalogCategory] = React.useState<string>('All');
  const [catalogCondition, setCatalogCondition] = React.useState<string>('All');
  const [catalogSort, setCatalogSort] = React.useState<string>('featured');
  const [catalogCursor, setCatalogCursor] =
    React.useState<QueryDocumentSnapshot | null>(null);
  const [catalogHasMore, setCatalogHasMore] = React.useState(false);
  const [catalogLoadingMore, setCatalogLoadingMore] = React.useState(false);
  const [totalVerifiedCount, setTotalVerifiedCount] = React.useState<number | null>(null);

  const [myListings, setMyListings] = React.useState<Listing[]>([]);
  const [adminListings, setAdminListings] = React.useState<Listing[]>([]);
  const [adminFilterTab, setAdminFilterTab] =
    React.useState<AdminListingTab>('pending_review');
  const [adminListingsCursor, setAdminListingsCursor] =
    React.useState<QueryDocumentSnapshot | null>(null);
  const [adminListingsHasMore, setAdminListingsHasMore] = React.useState(false);
  const [adminListingsLoadingMore, setAdminListingsLoadingMore] = React.useState(false);
  const [listingsLoading, setListingsLoading] = React.useState(true);

  const [buyerOrders, setBuyerOrders] = React.useState<Order[]>([]);
  const [sellerOrders, setSellerOrders] = React.useState<Order[]>([]);
  const [adminOrders, setAdminOrders] = React.useState<Order[]>([]);
  const [adminEscrowTab, setAdminEscrowTab] =
    React.useState<AdminEscrowTab>('active');
  const [adminOrdersCursor, setAdminOrdersCursor] =
    React.useState<QueryDocumentSnapshot | null>(null);
  const [adminOrdersHasMore, setAdminOrdersHasMore] = React.useState(false);
  const [adminOrdersLoadingMore, setAdminOrdersLoadingMore] = React.useState(false);
  const [adminCounts, setAdminCounts] = React.useState<AdminServerCounts>({
    pending: 0,
    verified: 0,
    rejected: 0,
    activeEscrow: 0,
    disputedEscrow: 0,
    settledEscrow: 0,
  });
  const [adminRefreshing, setAdminRefreshing] = React.useState(false);

  const [sellerPayout, setSellerPayout] = React.useState<SellerPayoutProfile | null>(null);
  const [adminSellerPayouts, setAdminSellerPayouts] = React.useState<
    Record<string, SellerPayoutProfile>
  >({});
  const fetchedSellerPayoutsRef = React.useRef<Set<string>>(new Set());
  const [buyerPins, setBuyerPins] = React.useState<Record<string, string>>({});

  const [listingGalleryCache, setListingGalleryCache] = React.useState<
    Record<string, string[]>
  >({});
  const inFlightMediaRef = React.useRef<Set<string>>(new Set());
  const [mediaLoadingId, setMediaLoadingId] = React.useState<string | null>(null);

  const [selectedListingId, setSelectedListingId] = React.useState<string | null>(null);
  const [liveQuestions, setLiveQuestions] = React.useState<ListingQuestion[]>([]);
  const [olderQuestions, setOlderQuestions] = React.useState<ListingQuestion[]>([]);
  const [questionsCursor, setQuestionsCursor] =
    React.useState<QueryDocumentSnapshot | null>(null);
  const [hasMoreQuestions, setHasMoreQuestions] = React.useState(false);
  const [loadingMoreQuestions, setLoadingMoreQuestions] = React.useState(false);
  const [returnRoute, setReturnRoute] = React.useState<'marketplace' | 'activity'>('marketplace');
  const [editingListing, setEditingListing] = React.useState<Listing | null>(null);

  const [checkoutListing, setCheckoutListing] = React.useState<Listing | null>(null);
  const [checkoutOpen, setCheckoutOpen] = React.useState(false);
  const [resumedReceipt, setResumedReceipt] = React.useState<ResumedEscrowReceipt | null>(null);
  const resumedRefChecked = React.useRef<string | null>(null);

  const isAdmin = React.useMemo(() => {
    if (!user) return false;
    const isBootstrappedEmail =
      user.emailVerified && user.email === BOOTSTRAPPED_ADMIN_EMAIL;
    return isBootstrappedEmail || isAdminDoc;
  }, [user, isAdminDoc]);

  React.useEffect(() => {
    const onQuotaExceeded = () => setMapsQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', onQuotaExceeded);
    return () => window.removeEventListener('gmp-quota-exceeded', onQuotaExceeded);
  }, []);

  React.useEffect(() => {
    let active = true;
    testFirestoreConnection().then((connected) => {
      if (active) {
        setFirestoreOffline(!connected);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const syncSignedInUser = React.useCallback(
    async (firebaseUser: User) => {
      const isBootstrapped =
        firebaseUser.emailVerified &&
        firebaseUser.email === BOOTSTRAPPED_ADMIN_EMAIL;

      try {
        const adminSnap = await getDoc(doc(db, 'admins', firebaseUser.uid));
        setIsAdminDoc(adminSnap.exists());
      } catch {
        setIsAdminDoc(false);
      }

      if (firebaseUser.emailVerified && firebaseUser.email) {
        const userRef = doc(db, 'users', firebaseUser.uid);
        let userSnap;
        try {
          userSnap = await getDoc(userRef);
          setFirestoreOffline(false);
        } catch (err) {
          reportFirestoreError(err, OperationType.GET, `users/${firebaseUser.uid}`, {
            fatal: !isFirestoreOfflineError(err),
          });
          return;
        }

        if (!userSnap.exists()) {
          try {
            await setDoc(userRef, {
              uid: firebaseUser.uid,
              email: firebaseUser.email,
              displayName: formatShortHandle(firebaseUser),
              campusHub: 'University Campus',
              role: isBootstrapped ? 'admin' : 'student',
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          } catch (err) {
            reportFirestoreError(err, OperationType.WRITE, `users/${firebaseUser.uid}`, {
              fatal: !isFirestoreOfflineError(err),
            });
          }
        }
      }
    },
    [reportFirestoreError]
  );

  const handleRetryConnection = async () => {
    setRetryingConnection(true);
    try {
      const ok = await testFirestoreConnection();
      setFirestoreOffline(!ok);
      if (ok) {
        if (auth.currentUser) {
          await syncSignedInUser(auth.currentUser);
        }
        toast.success('Reconnected to Cloud Firestore.');
      } else {
        toast.error('Still unable to reach Cloud Firestore. Check your internet connection.');
      }
    } finally {
      setRetryingConnection(false);
    }
  };

  React.useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      setUser(firebaseUser);
      setAuthReady(true);

      if (!firebaseUser) {
        setIsAdminDoc(false);
        setMyListings([]);
        setAdminListings([]);
        setAdminListingsCursor(null);
        setAdminListingsHasMore(false);
        setBuyerOrders([]);
        setSellerOrders([]);
        setAdminOrders([]);
        setAdminOrdersCursor(null);
        setAdminOrdersHasMore(false);
        setSellerPayout(null);
        setAdminSellerPayouts({});
        fetchedSellerPayoutsRef.current.clear();
        setBuyerPins({});
        return;
      }

      await syncSignedInUser(firebaseUser);
    });

    return () => unsubscribe();
  }, [syncSignedInUser]);

  // Lazy-load high-resolution photo gallery from /listingMedia/{listingId}
  const ensureListingMediaLoaded = React.useCallback(
    async (listing: Listing | null | undefined) => {
      if (!listing) return;
      if (listing.isPreviewOnly) {
        setListingGalleryCache((prev) =>
          prev[listing.id] ? prev : { ...prev, [listing.id]: listing.images }
        );
        return;
      }
      if (listingGalleryCache[listing.id] || inFlightMediaRef.current.has(listing.id)) {
        return;
      }
      inFlightMediaRef.current.add(listing.id);
      setMediaLoadingId(listing.id);
      try {
        const snap = await getDoc(doc(db, 'listingMedia', listing.id));
        const mediaData = snap.exists()
          ? (snap.data() as { images?: string[] })
          : null;
        const resolved =
          mediaData?.images && mediaData.images.length > 0
            ? mediaData.images
            : listing.images;
        setListingGalleryCache((prev) => ({
          ...prev,
          [listing.id]: resolved,
        }));
      } catch {
        // Fallback to cover thumbnail silently if media doc is inaccessible
        setListingGalleryCache((prev) => ({
          ...prev,
          [listing.id]: listing.images,
        }));
      } finally {
        inFlightMediaRef.current.delete(listing.id);
        setMediaLoadingId((curr) => (curr === listing.id ? null : curr));
      }
    },
    [listingGalleryCache]
  );

  // Targeted single-document seller NUBAN payout lookup for admin inspection & escrow release
  const ensureSellerPayoutLoaded = React.useCallback(
    async (sellerId: string): Promise<SellerPayoutProfile | undefined> => {
      if (!sellerId || !isAdmin) return undefined;
      if (adminSellerPayouts[sellerId]) {
        return adminSellerPayouts[sellerId];
      }
      if (fetchedSellerPayoutsRef.current.has(sellerId)) {
        return undefined;
      }
      fetchedSellerPayoutsRef.current.add(sellerId);
      try {
        const snap = await getDoc(doc(db, 'sellerPayouts', sellerId));
        if (snap.exists()) {
          const profile = snap.data() as SellerPayoutProfile;
          setAdminSellerPayouts((prev) => ({ ...prev, [sellerId]: profile }));
          return profile;
        }
      } catch {
        fetchedSellerPayoutsRef.current.delete(sellerId);
      }
      return undefined;
    },
    [isAdmin, adminSellerPayouts]
  );

  // Cursor-paginated verified catalog loader + server count
  const fetchCatalogPage = React.useCallback(
    async (options: { reset: boolean; cursor?: QueryDocumentSnapshot | null }) => {
      if (options.reset) {
        setListingsLoading(true);
      } else {
        setCatalogLoadingMore(true);
      }

      try {
        const constraints: QueryConstraint[] = [where('status', '==', 'verified')];
        if (catalogCategory !== 'All') {
          constraints.push(where('category', '==', catalogCategory));
        }
        if (catalogCondition !== 'All') {
          constraints.push(where('conditionGrade', '==', catalogCondition));
        }

        const canUsePriceOrder =
          catalogCategory === 'All' &&
          catalogCondition === 'All' &&
          (catalogSort === 'price-asc' || catalogSort === 'price-desc');

        if (canUsePriceOrder) {
          const dir = catalogSort === 'price-asc' ? 'asc' : 'desc';
          constraints.push(orderBy('price', dir), orderBy(documentId(), dir));
        } else {
          constraints.push(
            orderBy('createdAt', 'desc'),
            orderBy(documentId(), 'desc')
          );
        }

        if (!options.reset && options.cursor) {
          constraints.push(startAfter(options.cursor));
        }
        constraints.push(limit(CATALOG_PAGE_SIZE));

        const q = query(collection(db, 'listings'), ...constraints);
        const snap = await getDocs(q);
        setFirestoreOffline(false);

        const rows = snap.docs.map((d) => ({ ...(d.data() as Listing), id: d.id }));
        const lastDoc = snap.docs.length > 0 ? snap.docs[snap.docs.length - 1] : null;
        setCatalogCursor(lastDoc);
        setCatalogHasMore(snap.docs.length === CATALOG_PAGE_SIZE);

        if (options.reset) {
          setPublicListings(rows);
          const countSnap = await getCountFromServer(
            query(collection(db, 'listings'), where('status', '==', 'verified'))
          );
          setTotalVerifiedCount(countSnap.data().count);
        } else {
          setPublicListings((prev) => {
            const seen = new Set(prev.map((p) => p.id));
            return [...prev, ...rows.filter((r) => !seen.has(r.id))];
          });
        }
      } catch (err) {
        reportFirestoreError(err, OperationType.LIST, 'listings', {
          fatal: !isFirestoreOfflineError(err),
        });
      } finally {
        setListingsLoading(false);
        setCatalogLoadingMore(false);
      }
    },
    [catalogCategory, catalogCondition, catalogSort, reportFirestoreError]
  );

  React.useEffect(() => {
    void fetchCatalogPage({ reset: true });
  }, [fetchCatalogPage]);

  // Bounded live listeners for signed-in user's active listings & escrow orders
  React.useEffect(() => {
    if (!authReady || !user) return;

    const myListingsQ = query(
      collection(db, 'listings'),
      where('sellerId', '==', user.uid),
      orderBy('createdAt', 'desc'),
      orderBy(documentId(), 'desc'),
      limit(USER_LISTENER_LIMIT)
    );
    const unsubMyListings = onSnapshot(
      myListingsQ,
      (snap) => {
        setMyListings(snap.docs.map((d) => ({ ...(d.data() as Listing), id: d.id })));
      },
      (err) => reportFirestoreError(err, OperationType.LIST, 'listings')
    );

    const buyerOrdersQ = query(
      collection(db, 'orders'),
      where('buyerId', '==', user.uid),
      orderBy('createdAt', 'desc'),
      orderBy(documentId(), 'desc'),
      limit(USER_LISTENER_LIMIT)
    );
    const unsubBuyerOrders = onSnapshot(
      buyerOrdersQ,
      (snap) => {
        setBuyerOrders(snap.docs.map((d) => ({ ...(d.data() as Order), id: d.id })));
      },
      (err) => reportFirestoreError(err, OperationType.LIST, 'orders')
    );

    const sellerOrdersQ = query(
      collection(db, 'orders'),
      where('sellerId', '==', user.uid),
      orderBy('createdAt', 'desc'),
      orderBy(documentId(), 'desc'),
      limit(USER_LISTENER_LIMIT)
    );
    const unsubSellerOrders = onSnapshot(
      sellerOrdersQ,
      (snap) => {
        setSellerOrders(snap.docs.map((d) => ({ ...(d.data() as Order), id: d.id })));
      },
      (err) => reportFirestoreError(err, OperationType.LIST, 'orders')
    );

    const unsubSellerPayout = onSnapshot(
      doc(db, 'sellerPayouts', user.uid),
      (snap) => {
        setSellerPayout(
          snap.exists() ? (snap.data() as SellerPayoutProfile) : null
        );
      },
      (err) =>
        reportFirestoreError(err, OperationType.GET, `sellerPayouts/${user.uid}`, {
          fatal: false,
        })
    );

    return () => {
      unsubMyListings();
      unsubBuyerOrders();
      unsubSellerOrders();
      unsubSellerPayout();
    };
  }, [authReady, user, reportFirestoreError]);

  // Fetch buyer-only private 6-digit handoff PINs per funded escrow order
  React.useEffect(() => {
    if (!user || buyerOrders.length === 0) return;
    let active = true;

    for (const order of buyerOrders) {
      if (
        order.escrowStatus &&
        order.escrowStatus !== 'released' &&
        order.escrowStatus !== 'refunded' &&
        !buyerPins[order.id]
      ) {
        getDoc(doc(db, 'escrowPins', order.id))
          .then((snap) => {
            if (!active || !snap.exists()) return;
            const pin = (snap.data() as { pin?: string }).pin;
            if (pin) {
              setBuyerPins((prev) => ({ ...prev, [order.id]: pin }));
            }
          })
          .catch(() => {
            // Ignored silently for non-PIN legacy orders
          });
      }
    }

    return () => {
      active = false;
    };
  }, [user, buyerOrders, buyerPins]);

  // Admin KPI server counts + cursor-paginated queues
  const fetchAdminCounts = React.useCallback(async () => {
    if (!authReady || !user || !isAdmin) return;
    try {
      const [
        pendingSnap,
        verifiedSnap,
        rejectedSnap,
        activeEscrowSnap,
        disputedEscrowSnap,
        settledEscrowSnap,
      ] = await Promise.all([
        getCountFromServer(
          query(collection(db, 'listings'), where('status', '==', 'pending_review'))
        ),
        getCountFromServer(
          query(collection(db, 'listings'), where('status', '==', 'verified'))
        ),
        getCountFromServer(
          query(collection(db, 'listings'), where('status', '==', 'rejected'))
        ),
        getCountFromServer(
          query(
            collection(db, 'orders'),
            where('escrowStatus', 'in', [
              'funded',
              'ready_for_pickup',
              'out_for_delivery',
              'handoff_confirmed',
            ])
          )
        ),
        getCountFromServer(
          query(collection(db, 'orders'), where('escrowStatus', '==', 'disputed'))
        ),
        getCountFromServer(
          query(
            collection(db, 'orders'),
            where('escrowStatus', 'in', ['released', 'refunded'])
          )
        ),
      ]);

      setAdminCounts({
        pending: pendingSnap.data().count,
        verified: verifiedSnap.data().count,
        rejected: rejectedSnap.data().count,
        activeEscrow: activeEscrowSnap.data().count,
        disputedEscrow: disputedEscrowSnap.data().count,
        settledEscrow: settledEscrowSnap.data().count,
      });
    } catch (err) {
      reportFirestoreError(err, OperationType.LIST, 'listings', { fatal: false });
    }
  }, [authReady, user, isAdmin, reportFirestoreError]);

  const fetchAdminListingsPage = React.useCallback(
    async (options: {
      tab: AdminListingTab;
      reset: boolean;
      cursor?: QueryDocumentSnapshot | null;
    }) => {
      if (!authReady || !user || !isAdmin) return;
      if (!options.reset) setAdminListingsLoadingMore(true);

      try {
        const constraints: QueryConstraint[] = [];
        if (options.tab !== 'all') {
          constraints.push(where('status', '==', options.tab));
          constraints.push(orderBy('createdAt', 'desc'), orderBy(documentId(), 'desc'));
        } else {
          constraints.push(orderBy('createdAt', 'desc'));
        }

        if (!options.reset && options.cursor) {
          constraints.push(startAfter(options.cursor));
        }
        constraints.push(limit(ADMIN_PAGE_SIZE));

        const snap = await getDocs(query(collection(db, 'listings'), ...constraints));
        const rows = snap.docs.map((d) => ({ ...(d.data() as Listing), id: d.id }));
        const lastDoc = snap.docs.length > 0 ? snap.docs[snap.docs.length - 1] : null;
        setAdminListingsCursor(lastDoc);
        setAdminListingsHasMore(snap.docs.length === ADMIN_PAGE_SIZE);

        if (options.reset) {
          setAdminListings(rows);
        } else {
          setAdminListings((prev) => {
            const seen = new Set(prev.map((p) => p.id));
            return [...prev, ...rows.filter((r) => !seen.has(r.id))];
          });
        }
      } catch (err) {
        reportFirestoreError(err, OperationType.LIST, 'listings', { fatal: false });
      } finally {
        setAdminListingsLoadingMore(false);
      }
    },
    [authReady, user, isAdmin, reportFirestoreError]
  );

  const fetchAdminOrdersPage = React.useCallback(
    async (options: {
      tab: AdminEscrowTab;
      reset: boolean;
      cursor?: QueryDocumentSnapshot | null;
    }) => {
      if (!authReady || !user || !isAdmin) return;
      if (!options.reset) setAdminOrdersLoadingMore(true);

      try {
        const constraints: QueryConstraint[] = [];
        if (options.tab === 'active' || options.tab === 'overdue') {
          constraints.push(
            where('escrowStatus', 'in', [
              'funded',
              'ready_for_pickup',
              'out_for_delivery',
              'handoff_confirmed',
            ]),
            orderBy('createdAt', 'desc'),
            orderBy(documentId(), 'desc')
          );
        } else if (options.tab === 'disputed') {
          constraints.push(
            where('escrowStatus', '==', 'disputed'),
            orderBy('createdAt', 'desc'),
            orderBy(documentId(), 'desc')
          );
        } else if (options.tab === 'settled') {
          constraints.push(
            where('escrowStatus', 'in', ['released', 'refunded']),
            orderBy('createdAt', 'desc'),
            orderBy(documentId(), 'desc')
          );
        } else {
          constraints.push(orderBy('createdAt', 'desc'));
        }

        if (!options.reset && options.cursor) {
          constraints.push(startAfter(options.cursor));
        }
        constraints.push(limit(ADMIN_PAGE_SIZE));

        const snap = await getDocs(query(collection(db, 'orders'), ...constraints));
        const rows = snap.docs.map((d) => ({ ...(d.data() as Order), id: d.id }));
        const lastDoc = snap.docs.length > 0 ? snap.docs[snap.docs.length - 1] : null;
        setAdminOrdersCursor(lastDoc);
        setAdminOrdersHasMore(snap.docs.length === ADMIN_PAGE_SIZE);

        if (options.reset) {
          setAdminOrders(rows);
        } else {
          setAdminOrders((prev) => {
            const seen = new Set(prev.map((p) => p.id));
            return [...prev, ...rows.filter((r) => !seen.has(r.id))];
          });
        }
      } catch (err) {
        reportFirestoreError(err, OperationType.LIST, 'orders', { fatal: false });
      } finally {
        setAdminOrdersLoadingMore(false);
      }
    },
    [authReady, user, isAdmin, reportFirestoreError]
  );

  const refreshAdminWorkspace = React.useCallback(async () => {
    if (!authReady || !user || !isAdmin) return;
    setAdminRefreshing(true);
    try {
      await Promise.all([
        fetchAdminCounts(),
        fetchAdminListingsPage({ tab: adminFilterTab, reset: true }),
        fetchAdminOrdersPage({ tab: adminEscrowTab, reset: true }),
      ]);
    } finally {
      setAdminRefreshing(false);
    }
  }, [
    authReady,
    user,
    isAdmin,
    adminFilterTab,
    adminEscrowTab,
    fetchAdminCounts,
    fetchAdminListingsPage,
    fetchAdminOrdersPage,
  ]);

  React.useEffect(() => {
    if (!authReady || !user || !isAdmin) {
      setAdminListings([]);
      setAdminOrders([]);
      setAdminSellerPayouts({});
      fetchedSellerPayoutsRef.current.clear();
      return;
    }
    void fetchAdminCounts();
  }, [authReady, user, isAdmin, fetchAdminCounts]);

  React.useEffect(() => {
    if (!authReady || !user || !isAdmin) return;
    void fetchAdminListingsPage({ tab: adminFilterTab, reset: true });
  }, [authReady, user, isAdmin, adminFilterTab, fetchAdminListingsPage]);

  React.useEffect(() => {
    if (!authReady || !user || !isAdmin) return;
    void fetchAdminOrdersPage({ tab: adminEscrowTab, reset: true });
  }, [authReady, user, isAdmin, adminEscrowTab, fetchAdminOrdersPage]);

  const mergedLiveListings = React.useMemo(() => {
    const map = new window.Map<string, Listing>();
    for (const item of publicListings) map.set(item.id, item);
    for (const item of myListings) map.set(item.id, item);
    for (const item of adminListings) map.set(item.id, item);
    return Array.from(map.values());
  }, [publicListings, myListings, adminListings]);

  const showingPreviewCatalog =
    !listingsLoading &&
    mergedLiveListings.length === 0 &&
    catalogCategory === 'All' &&
    catalogCondition === 'All' &&
    (totalVerifiedCount === null || totalVerifiedCount === 0);

  const displayListings: Listing[] = React.useMemo(() => {
    if (showingPreviewCatalog) {
      return SEED_LISTINGS.map((item) => ({ ...item, isPreviewOnly: true }));
    }
    return mergedLiveListings;
  }, [showingPreviewCatalog, mergedLiveListings]);

  const mergedOrders = React.useMemo(() => {
    const map = new window.Map<string, Order>();
    for (const o of buyerOrders) map.set(o.id, o);
    for (const o of sellerOrders) map.set(o.id, o);
    for (const o of adminOrders) map.set(o.id, o);
    return Array.from(map.values());
  }, [buyerOrders, sellerOrders, adminOrders]);

  const selectedListing = React.useMemo(() => {
    if (!selectedListingId) return null;
    return displayListings.find((l) => l.id === selectedListingId) ?? null;
  }, [displayListings, selectedListingId]);

  const selectedListingOrder = React.useMemo(() => {
    if (!selectedListing) return null;
    return (
      mergedOrders.find(
        (o) => o.listingId === selectedListing.id && o.status !== 'cancelled'
      ) ?? null
    );
  }, [selectedListing, mergedOrders]);

  // Lazy-load high-resolution gallery when opening ProductDetailPage or SellItemView edit
  React.useEffect(() => {
    if (selectedListing) {
      void ensureListingMediaLoaded(selectedListing);
    }
  }, [selectedListing?.id, ensureListingMediaLoaded]);

  React.useEffect(() => {
    if (editingListing) {
      void ensureListingMediaLoaded(editingListing);
    }
  }, [editingListing?.id, ensureListingMediaLoaded]);

  // Bounded live Q&A listener (latest 25) + cursor load-more for older questions
  React.useEffect(() => {
    setOlderQuestions([]);
    setQuestionsCursor(null);
    setHasMoreQuestions(false);

    if (!selectedListing || selectedListing.isPreviewOnly) {
      setLiveQuestions([]);
      return;
    }

    const questionsQ = query(
      collection(db, 'listingQuestions'),
      where('listingId', '==', selectedListing.id),
      orderBy('createdAt', 'desc'),
      orderBy(documentId(), 'desc'),
      limit(QUESTIONS_PAGE_SIZE)
    );
    const unsubQuestions = onSnapshot(
      questionsQ,
      (snap) => {
        const rows = snap.docs.map((d) => ({
          ...(d.data() as ListingQuestion),
          id: d.id,
        }));
        setLiveQuestions(rows);
        if (snap.docs.length === QUESTIONS_PAGE_SIZE) {
          setQuestionsCursor((prev) => prev ?? snap.docs[snap.docs.length - 1]);
          setHasMoreQuestions((prev) => prev || snap.docs.length === QUESTIONS_PAGE_SIZE);
        }
      },
      (err) => {
        reportFirestoreError(err, OperationType.LIST, 'listingQuestions', {
          fatal: false,
        });
      }
    );

    return () => unsubQuestions();
  }, [selectedListing?.id, selectedListing?.isPreviewOnly, reportFirestoreError]);

  const handleLoadMoreQuestions = React.useCallback(async () => {
    if (!selectedListing || selectedListing.isPreviewOnly || !questionsCursor) return;
    setLoadingMoreQuestions(true);
    try {
      const nextQ = query(
        collection(db, 'listingQuestions'),
        where('listingId', '==', selectedListing.id),
        orderBy('createdAt', 'desc'),
        orderBy(documentId(), 'desc'),
        startAfter(questionsCursor),
        limit(QUESTIONS_PAGE_SIZE)
      );
      const snap = await getDocs(nextQ);
      const rows = snap.docs.map((d) => ({
        ...(d.data() as ListingQuestion),
        id: d.id,
      }));
      setOlderQuestions((prev) => {
        const seen = new Set(prev.map((q) => q.id));
        return [...prev, ...rows.filter((r) => !seen.has(r.id))];
      });
      setQuestionsCursor(
        snap.docs.length > 0 ? snap.docs[snap.docs.length - 1] : null
      );
      setHasMoreQuestions(snap.docs.length === QUESTIONS_PAGE_SIZE);
    } catch (err) {
      reportFirestoreError(err, OperationType.LIST, 'listingQuestions', {
        fatal: false,
      });
    } finally {
      setLoadingMoreQuestions(false);
    }
  }, [selectedListing, questionsCursor, reportFirestoreError]);

  const listingQuestions = React.useMemo(() => {
    const map = new window.Map<string, ListingQuestion>();
    for (const q of liveQuestions) map.set(q.id, q);
    for (const q of olderQuestions) {
      if (!map.has(q.id)) map.set(q.id, q);
    }
    return Array.from(map.values()).sort(
      (a, b) =>
        (getTimestampMillis(b.createdAt) ?? 0) -
        (getTimestampMillis(a.createdAt) ?? 0)
    );
  }, [liveQuestions, olderQuestions]);

  const pendingCount = isAdmin
    ? adminCounts.pending
    : displayListings.filter((l) => l.status === 'pending_review').length;

  const handleSignIn = async () => {
    try {
      await signInWithGoogle();
      toast.success('Signed in successfully.');
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'Google sign-in could not be completed.'
      );
    }
  };

  const handleSignOut = async () => {
    await signOutAccount();
    toast.success('Signed out.');
  };

  const handleSeedCatalog = async () => {
    if (!user || !isAdmin) return;
    let currentPath = 'listings';
    try {
      let createdCount = 0;
      for (const item of SEED_LISTINGS) {
        currentPath = `listings/${item.id}`;
        const itemRef = doc(db, 'listings', item.id);
        const mediaRef = doc(db, 'listingMedia', item.id);
        const existingSnap = await getDoc(itemRef);
        if (!existingSnap.exists()) {
          const batch = writeBatch(db);
          batch.set(itemRef, {
            ...item,
            images: [item.images[0]],
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          batch.set(mediaRef, {
            id: item.id,
            listingId: item.id,
            sellerId: item.sellerId,
            images: item.images,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          await batch.commit();
          createdCount += 1;
        }
      }
      await Promise.all([
        fetchCatalogPage({ reset: true }),
        refreshAdminWorkspace(),
      ]);
      toast.success(
        createdCount > 0
          ? `Synced ${createdCount} sample campus listing${createdCount === 1 ? '' : 's'} to Firestore.`
          : 'Sample campus inventory is already present in Firestore.'
      );
    } catch (err) {
      reportFirestoreError(err, OperationType.WRITE, currentPath, { notifyUser: true });
    }
  };

  const handleSubmitListing = async (payload: {
    id?: string;
    title: string;
    price: number;
    originalRetailPrice: number;
    category: ListingCategory;
    conditionGrade: ConditionGrade;
    pickupLocation: string;
    allowLocalDelivery: boolean;
    deliveryFee: number;
    images: string[];
    shortSummary: string;
    fullDetails: string;
  }) => {
    if (!user) return;
    const isRevision = Boolean(payload.id);
    const listingId = payload.id ?? generateDocId('item');
    const listingRef = doc(db, 'listings', listingId);
    const mediaRef = doc(db, 'listingMedia', listingId);
    const deliveryFee = payload.allowLocalDelivery
      ? payload.deliveryFee ?? ESCROW_FEES.defaultLocalDeliveryFee
      : 0;

    try {
      const compactThumb = await createCompactThumbnail(payload.images[0]);
      const batch = writeBatch(db);

      if (isRevision) {
        batch.update(listingRef, {
          title: payload.title,
          price: payload.price,
          originalRetailPrice: payload.originalRetailPrice,
          category: payload.category,
          conditionGrade: payload.conditionGrade,
          pickupLocation: payload.pickupLocation,
          allowLocalDelivery: payload.allowLocalDelivery,
          deliveryFee,
          images: [compactThumb],
          shortSummary: payload.shortSummary,
          fullDetails: payload.fullDetails,
          status: 'pending_review',
          updatedAt: serverTimestamp(),
        });

        const existingMediaSnap = await getDoc(mediaRef);
        if (existingMediaSnap.exists()) {
          batch.update(mediaRef, {
            images: payload.images,
            updatedAt: serverTimestamp(),
          });
        } else {
          batch.set(mediaRef, {
            id: listingId,
            listingId,
            sellerId: user.uid,
            images: payload.images,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }

        await batch.commit();
        setListingGalleryCache((prev) => ({
          ...prev,
          [listingId]: payload.images,
        }));
        toast.success('Listing updated and resubmitted for manual review.');
        setEditingListing(null);
        setActiveRoute('activity');
      } else {
        batch.set(listingRef, {
          id: listingId,
          title: payload.title,
          price: payload.price,
          originalRetailPrice: payload.originalRetailPrice,
          category: payload.category,
          conditionGrade: payload.conditionGrade,
          pickupLocation: payload.pickupLocation,
          allowLocalDelivery: payload.allowLocalDelivery,
          deliveryFee,
          images: [compactThumb],
          shortSummary: payload.shortSummary,
          fullDetails: payload.fullDetails,
          sellerId: user.uid,
          sellerName: formatShortHandle(user),
          status: 'pending_review',
          inspectionNotes: '',
          inspectionChecklist: [],
          inspectorName: '',
          buyerId: '',
          buyerName: '',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        batch.set(mediaRef, {
          id: listingId,
          listingId,
          sellerId: user.uid,
          images: payload.images,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        await batch.commit();
        setListingGalleryCache((prev) => ({
          ...prev,
          [listingId]: payload.images,
        }));
        toast.success('Listing submitted to Admin Review queue.');
        setActiveRoute('activity');
      }
      if (isAdmin) {
        void refreshAdminWorkspace();
      }
    } catch (err) {
      reportFirestoreError(err, OperationType.WRITE, `listings/${listingId}`, {
        notifyUser: true,
      });
    }
  };

  const handleDeleteListing = async (listing: Listing) => {
    try {
      const batch = writeBatch(db);
      const mediaRef = doc(db, 'listingMedia', listing.id);
      const mediaSnap = await getDoc(mediaRef);
      if (mediaSnap.exists()) {
        batch.delete(mediaRef);
      }
      batch.delete(doc(db, 'listings', listing.id));
      await batch.commit();
      setListingGalleryCache((prev) => {
        const next = { ...prev };
        delete next[listing.id];
        return next;
      });
      if (isAdmin) {
        void refreshAdminWorkspace();
      }
      toast.success('Listing withdrawn.');
    } catch (err) {
      reportFirestoreError(err, OperationType.DELETE, `listings/${listing.id}`, {
        notifyUser: true,
      });
    }
  };

  const handleOpenCheckout = (listing: Listing) => {
    if (!user) {
      void handleSignIn();
      return;
    }
    if (listing.isPreviewOnly) {
      toast.info('Sign in as the campus admin to sync sample inventory into Firestore first.');
      return;
    }
    if (listing.sellerId === user.uid) {
      toast.error('Sellers cannot purchase their own listing.');
      return;
    }
    setResumedReceipt(null);
    setCheckoutListing(listing);
    setCheckoutOpen(true);
  };

  const handleAskQuestion = async (listing: Listing, question: string) => {
    if (!user) {
      await handleSignIn();
      return;
    }
    if (listing.isPreviewOnly) {
      toast.info('Sync sample inventory into Firestore before posting live questions.');
      return;
    }
    const questionId = generateDocId('qa');
    try {
      await setDoc(doc(db, 'listingQuestions', questionId), {
        id: questionId,
        listingId: listing.id,
        sellerId: listing.sellerId,
        askerId: user.uid,
        askerName: formatShortHandle(user),
        question: question.trim(),
        answer: '',
        createdAt: serverTimestamp(),
      });
      toast.success('Question posted to verified Q&A.');
    } catch (err) {
      reportFirestoreError(err, OperationType.WRITE, `listingQuestions/${questionId}`, {
        notifyUser: true,
        fatal: false,
      });
      throw err;
    }
  };

  const handleAnswerQuestion = async (
    questionItem: ListingQuestion,
    answer: string
  ) => {
    if (!user) {
      await handleSignIn();
      return;
    }
    try {
      await updateDoc(doc(db, 'listingQuestions', questionItem.id), {
        answer: answer.trim(),
        answeredAt: serverTimestamp(),
      });
      toast.success('Seller reply posted.');
    } catch (err) {
      reportFirestoreError(
        err,
        OperationType.UPDATE,
        `listingQuestions/${questionItem.id}`,
        { notifyUser: true, fatal: false }
      );
      throw err;
    }
  };

  const handleFinalizeEscrowOrder = React.useCallback(
    async (payload: FinalizeEscrowOrderPayload) => {
      if (!user) {
        await handleSignIn();
        return;
      }
      if (payload.alreadyCommitted) {
        if (payload.handoffPin) {
          setBuyerPins((prev) => ({ ...prev, [payload.orderId]: payload.handoffPin }));
        }
        setPublicListings((prev) =>
          prev.filter((item) => item.id !== payload.listing.id)
        );
        void fetchCatalogPage({ reset: true });
        toast.success('Payment locked in escrow. Save your 6-digit handoff PIN.');
        return;
      }

      const buyerName = formatShortHandle(user);
      const batch = writeBatch(db);

      batch.update(doc(db, 'listings', payload.listing.id), {
        status: 'reserved',
        buyerId: user.uid,
        buyerName,
        updatedAt: serverTimestamp(),
      });

      batch.set(doc(db, 'orders', payload.orderId), {
        id: payload.orderId,
        listingId: payload.listing.id,
        listingTitle: payload.listing.title,
        price: payload.totalCharge,
        pickupLocation: payload.listing.pickupLocation,
        conditionGrade: payload.listing.conditionGrade,
        sellerId: payload.listing.sellerId,
        sellerName: payload.listing.sellerName,
        buyerId: user.uid,
        buyerName,
        status: 'reserved',
        meetupWindow: payload.meetupWindow,
        fulfillmentMethod: payload.fulfillmentMethod,
        deliveryAddress: payload.deliveryAddress,
        itemAmount: payload.itemAmount,
        deliveryFee: payload.deliveryFee,
        sellerCommission: payload.sellerCommission,
        netSellerPayout: payload.netSellerPayout,
        escrowStatus: 'funded',
        paymentProvider: payload.paymentProvider,
        paymentReference: payload.paymentReference,
        handoffPinHash: payload.handoffPinHash || '',
        transferReference: '',
        refundReference: '',
        disputeReason: '',
        disputeNotes: '',
        escrowStageUpdatedAt: serverTimestamp(),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      batch.set(doc(db, 'escrowPins', payload.orderId), {
        orderId: payload.orderId,
        buyerId: user.uid,
        sellerId: payload.listing.sellerId,
        pin: payload.handoffPin,
        createdAt: serverTimestamp(),
      });

      try {
        await batch.commit();
        setBuyerPins((prev) => ({ ...prev, [payload.orderId]: payload.handoffPin }));
        setPublicListings((prev) =>
          prev.filter((item) => item.id !== payload.listing.id)
        );
        void fetchCatalogPage({ reset: true });
        toast.success('Payment locked in escrow. Save your 6-digit handoff PIN.');
      } catch (err) {
        reportFirestoreError(err, OperationType.WRITE, `orders/${payload.orderId}`, {
          notifyUser: true,
        });
        throw err;
      }
    },
    [user, reportFirestoreError, fetchCatalogPage]
  );

  // Auto-resume Paystack checkout after returning from redirect callback
  React.useEffect(() => {
    if (!authReady || !user || listingsLoading) return;

    const params = new URLSearchParams(window.location.search);
    const refParam = params.get('reference') || params.get('trxref') || '';
    if (!refParam || resumedRefChecked.current === refParam) return;
    resumedRefChecked.current = refParam;

    const pending = readPendingPaystackCheckout();
    window.history.replaceState({}, '', window.location.pathname);

    let cancelled = false;
    (async () => {
      try {
        const verified = await verifyEscrowPayment({
          reference: refParam,
          checkoutToken: pending?.checkoutToken,
          expectedTotal: pending?.expectedTotal,
        });
        if (cancelled || !verified.verified) return;

        const existingOrder = mergedOrders.find(
          (o) => o.paymentReference === verified.reference
        );
        const targetListingId =
          verified.session?.listingId ||
          pending?.listingId ||
          existingOrder?.listingId;
        let targetListing = mergedLiveListings.find(
          (l) => l.id === targetListingId
        );
        if (!targetListing && targetListingId) {
          const listingSnap = await getDoc(doc(db, 'listings', targetListingId));
          if (listingSnap.exists()) {
            targetListing = { ...(listingSnap.data() as Listing), id: listingSnap.id };
          }
        }

        if (!targetListing) {
          clearPendingPaystackCheckout();
          toast.info('Payment verified. Check My Activity for your escrow receipt.');
          return;
        }

        if (existingOrder) {
          clearPendingPaystackCheckout();
          setResumedReceipt({
            orderId: existingOrder.id,
            reference: verified.reference,
            handoffPin:
              verified.session?.handoffPin || buyerPins[existingOrder.id] || '',
            fulfillmentMethod:
              existingOrder.fulfillmentMethod ?? 'hub_pickup',
            deliveryAddress: existingOrder.deliveryAddress ?? '',
            listing: targetListing,
          });
          setCheckoutListing(targetListing);
          setCheckoutOpen(true);
          return;
        }

        const srv = verified.session;
        const fulfillmentMethod =
          srv?.fulfillmentMethod ?? pending?.fulfillmentMethod ?? 'hub_pickup';
        const deliveryAddress =
          srv?.deliveryAddress ?? pending?.deliveryAddress ?? '';
        const meetupWindow =
          srv?.meetupWindow ?? pending?.meetupWindow ?? 'Weekdays, 12:00 PM - 2:00 PM';
        const calc = calculateEscrowAmounts(
          targetListing.price,
          fulfillmentMethod,
          targetListing.deliveryFee
        );

        const orderId = srv?.orderId ?? generateDocId('ord');
        const handoffPin = srv?.handoffPin ?? '';

        await handleFinalizeEscrowOrder({
          alreadyCommitted: Boolean(verified.orderCommitted),
          orderId,
          listing: targetListing,
          fulfillmentMethod,
          deliveryAddress,
          meetupWindow,
          itemAmount: srv?.itemAmount ?? calc.itemAmount,
          deliveryFee: srv?.deliveryFee ?? calc.deliveryFee,
          totalCharge: srv?.totalCharge ?? calc.totalCharge,
          sellerCommission: srv?.sellerCommission ?? calc.sellerCommission,
          netSellerPayout: srv?.netSellerPayout ?? calc.netSellerPayout,
          paymentProvider: verified.mode,
          paymentReference: verified.reference,
          handoffPin,
        });

        clearPendingPaystackCheckout();
        setResumedReceipt({
          orderId,
          reference: verified.reference,
          handoffPin,
          fulfillmentMethod,
          deliveryAddress,
          listing: targetListing,
        });
        setCheckoutListing(targetListing);
        setCheckoutOpen(true);
      } catch (err) {
        if (!cancelled) {
          toast.error(
            err instanceof Error
              ? err.message
              : 'Unable to resume Paystack escrow checkout automatically.'
          );
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    authReady,
    user,
    listingsLoading,
    mergedLiveListings,
    mergedOrders,
    buyerPins,
    handleFinalizeEscrowOrder,
  ]);

  const handleSaveSellerPayout = async (bank: {
    bankCode: string;
    bankName: string;
    accountNumber: string;
  }) => {
    if (!user) return;
    const resolved = await resolveSellerBankAccount(bank);
    try {
      await setDoc(doc(db, 'sellerPayouts', user.uid), {
        uid: user.uid,
        bankName: resolved.bankName,
        bankCode: resolved.bankCode,
        accountNumberMasked: resolved.accountNumberMasked,
        accountName: resolved.accountName,
        recipientCode: resolved.recipientCode,
        updatedAt: serverTimestamp(),
      });
      toast.success(`Verified & saved ${resolved.bankName} (${resolved.accountNumberMasked}).`);
    } catch (err) {
      reportFirestoreError(err, OperationType.WRITE, `sellerPayouts/${user.uid}`, {
        notifyUser: true,
      });
      throw err;
    }
  };

  const handleConfirmDelivery = async (order: Order) => {
    try {
      await transitionEscrowOrder({
        orderId: order.id,
        nextStage: 'handoff_confirmed',
      });
      toast.success('Delivery confirmed. Share your 6-digit PIN with admin/rider to finalize payout.');
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'Unable to confirm delivery receipt.'
      );
    }
  };

  const handleFreezeDispute = async (
    order: Order,
    reason: string,
    notes: string
  ) => {
    try {
      await transitionEscrowOrder({
        orderId: order.id,
        nextStage: 'disputed',
        disputeReason: reason,
        disputeNotes: notes,
      });
      toast.success('Escrow frozen. Campus admin will review your report before any payout.');
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'Unable to freeze escrow dispute.'
      );
    }
  };

  const handleUpdateEscrowStage = async (
    order: Order,
    nextStage: 'ready_for_pickup' | 'out_for_delivery'
  ) => {
    if (!user || !isAdmin) return;
    try {
      await transitionEscrowOrder({
        orderId: order.id,
        nextStage,
      });
      void refreshAdminWorkspace();
      toast.success(
        nextStage === 'ready_for_pickup'
          ? 'Marked ready for pickup at campus hub.'
          : 'Marked dispatched with local courier.'
      );
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'Unable to update escrow fulfillment stage.'
      );
    }
  };

  const handleReleaseEscrow = async (
    order: Order,
    enteredPin: string,
    bypassPinForDispute = false
  ) => {
    if (!user || !isAdmin) return;
    const res = await releaseEscrowPayout({
      orderId: order.id,
      enteredPin,
      bypassPinForDispute,
    });

    if (res.orderCommitted) {
      void refreshAdminWorkspace();
      toast.success(res.payoutNote || 'Escrow payout released to seller.');
      return;
    }

    const batch = writeBatch(db);
    batch.update(doc(db, 'orders', order.id), {
      status: 'completed',
      escrowStatus: 'released',
      transferReference: res.transferReference,
      escrowStageUpdatedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.update(doc(db, 'listings', order.listingId), {
      status: 'sold',
      updatedAt: serverTimestamp(),
    });

    try {
      await batch.commit();
      void refreshAdminWorkspace();
      toast.success(res.payoutNote || 'Escrow payout released to seller.');
    } catch (err) {
      reportFirestoreError(err, OperationType.UPDATE, `orders/${order.id}`, {
        notifyUser: true,
      });
      throw err;
    }
  };

  const handleRefundDispute = async (order: Order, resolutionNote: string) => {
    if (!user || !isAdmin) return;
    const cleanNote =
      resolutionNote.trim() ||
      order.disputeNotes ||
      order.disputeReason ||
      'Refund approved after admin inspection.';

    const refundRes = await refundEscrowPayment({
      orderId: order.id,
      paymentReference: order.paymentReference || '',
      paymentProvider: order.paymentProvider || 'test_escrow',
      reason: cleanNote,
    });

    if (refundRes.orderCommitted) {
      void Promise.all([
        fetchCatalogPage({ reset: true }),
        refreshAdminWorkspace(),
      ]);
      toast.success(
        refundRes.note ||
          'Buyer refund processed and item returned to verified inventory.'
      );
      return;
    }

    const batch = writeBatch(db);
    batch.update(doc(db, 'orders', order.id), {
      status: 'cancelled',
      escrowStatus: 'refunded',
      refundReference: refundRes.refundReference,
      disputeNotes: cleanNote,
      escrowStageUpdatedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.update(doc(db, 'listings', order.listingId), {
      status: 'verified',
      buyerId: '',
      buyerName: '',
      updatedAt: serverTimestamp(),
    });

    try {
      await batch.commit();
      void Promise.all([
        fetchCatalogPage({ reset: true }),
        refreshAdminWorkspace(),
      ]);
      toast.success(
        refundRes.note ||
          'Buyer refund processed and item returned to verified inventory.'
      );
    } catch (err) {
      reportFirestoreError(err, OperationType.UPDATE, `orders/${order.id}`, {
        notifyUser: true,
      });
      throw err;
    }
  };

  // Legacy non-escrow order helpers
  const handleCompleteOrderOrListing = async (listing: Listing) => {
    const matchingOrder = mergedOrders.find(
      (o) => o.listingId === listing.id && o.status === 'reserved'
    );
    const batch = writeBatch(db);
    batch.update(doc(db, 'listings', listing.id), {
      status: 'sold',
      updatedAt: serverTimestamp(),
    });
    if (matchingOrder) {
      batch.update(doc(db, 'orders', matchingOrder.id), {
        status: 'completed',
        updatedAt: serverTimestamp(),
      });
    }
    try {
      await batch.commit();
      toast.success('Handoff confirmed. Listing marked as sold.');
    } catch (err) {
      reportFirestoreError(err, OperationType.UPDATE, `listings/${listing.id}`, {
        notifyUser: true,
      });
    }
  };

  const handleCancelOrderOrListing = async (listing: Listing) => {
    const matchingOrder = mergedOrders.find(
      (o) => o.listingId === listing.id && o.status === 'reserved'
    );
    const batch = writeBatch(db);
    batch.update(doc(db, 'listings', listing.id), {
      status: 'verified',
      buyerId: '',
      buyerName: '',
      updatedAt: serverTimestamp(),
    });
    if (matchingOrder) {
      batch.update(doc(db, 'orders', matchingOrder.id), {
        status: 'cancelled',
        updatedAt: serverTimestamp(),
      });
    }
    try {
      await batch.commit();
      toast.success('Reservation released. Item is available again.');
    } catch (err) {
      reportFirestoreError(err, OperationType.UPDATE, `listings/${listing.id}`, {
        notifyUser: true,
      });
    }
  };

  const handleCompleteOrder = async (order: Order) => {
    const batch = writeBatch(db);
    batch.update(doc(db, 'orders', order.id), {
      status: 'completed',
      updatedAt: serverTimestamp(),
    });
    batch.update(doc(db, 'listings', order.listingId), {
      status: 'sold',
      updatedAt: serverTimestamp(),
    });
    try {
      await batch.commit();
      toast.success('Pickup handoff confirmed.');
    } catch (err) {
      reportFirestoreError(err, OperationType.UPDATE, `orders/${order.id}`, {
        notifyUser: true,
      });
    }
  };

  const handleCancelOrder = async (order: Order) => {
    const batch = writeBatch(db);
    batch.update(doc(db, 'orders', order.id), {
      status: 'cancelled',
      updatedAt: serverTimestamp(),
    });
    batch.update(doc(db, 'listings', order.listingId), {
      status: 'verified',
      buyerId: '',
      buyerName: '',
      updatedAt: serverTimestamp(),
    });
    try {
      await batch.commit();
      toast.success('Reservation cancelled.');
    } catch (err) {
      reportFirestoreError(err, OperationType.UPDATE, `orders/${order.id}`, {
        notifyUser: true,
      });
    }
  };

  const handleApproveListing = async (
    listing: Listing,
    payload: {
      conditionGrade: ConditionGrade;
      inspectionNotes: string;
      inspectionChecklist: InspectionChecklist;
    }
  ) => {
    if (!user || !isAdmin) return;
    try {
      await updateDoc(doc(db, 'listings', listing.id), {
        status: 'verified',
        conditionGrade: payload.conditionGrade,
        inspectionNotes: payload.inspectionNotes,
        inspectionChecklist: payload.inspectionChecklist,
        inspectorName: formatShortHandle(user),
        updatedAt: serverTimestamp(),
      });
      void Promise.all([
        fetchCatalogPage({ reset: true }),
        refreshAdminWorkspace(),
      ]);
      toast.success(`Verified and published (${payload.conditionGrade} Condition).`);
    } catch (err) {
      reportFirestoreError(err, OperationType.UPDATE, `listings/${listing.id}`, {
        notifyUser: true,
      });
    }
  };

  const handleRejectListing = async (
    listing: Listing,
    payload: {
      inspectionNotes: string;
      inspectionChecklist: InspectionChecklist;
    }
  ) => {
    if (!user || !isAdmin) return;
    try {
      await updateDoc(doc(db, 'listings', listing.id), {
        status: 'rejected',
        inspectionNotes: payload.inspectionNotes,
        inspectionChecklist: payload.inspectionChecklist,
        inspectorName: formatShortHandle(user),
        updatedAt: serverTimestamp(),
      });
      void refreshAdminWorkspace();
      toast.success('Revision requested from seller.');
    } catch (err) {
      reportFirestoreError(err, OperationType.UPDATE, `listings/${listing.id}`, {
        notifyUser: true,
      });
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-background text-foreground">
      {firestoreOffline && (
        <div className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2 text-xs md:text-sm flex flex-wrap items-center justify-center gap-3">
          <span>
            Unable to reach Cloud Firestore. Showing sample catalog until connection is restored.
          </span>
          <button
            type="button"
            onClick={handleRetryConnection}
            disabled={retryingConnection}
            className="underline font-semibold text-amber-950 hover:text-amber-800 cursor-pointer disabled:opacity-60"
          >
            {retryingConnection ? 'Reconnecting...' : 'Retry connection'}
          </button>
        </div>
      )}

      {mapsQuotaExceeded && (
        <div className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2.5 text-xs md:text-sm text-center sticky top-0 z-50 shadow-sm">
          <span>
            Google Maps Platform quota reached. If you are the app owner, visit{' '}
            <a
              href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
              target="_blank"
              rel="noopener noreferrer"
              className="underline font-semibold text-amber-950 hover:text-amber-800"
            >
              maps developer site
            </a>{' '}
            for instructions to update your account.
          </span>
        </div>
      )}

      <Navbar
        activeRoute={activeRoute}
        onNavigate={(route) => {
          if (route !== 'sell') setEditingListing(null);
          setSelectedListingId(null);
          setActiveRoute(route);
        }}
        user={user}
        pendingCount={pendingCount}
        isAdmin={isAdmin}
        onSignIn={handleSignIn}
        onSignOut={handleSignOut}
      />

      <main className="flex-1">
        {selectedListing ? (
          <ProductDetailPage
            listing={selectedListing}
            galleryImages={listingGalleryCache[selectedListing.id]}
            galleryLoading={mediaLoadingId === selectedListing.id}
            activeOrder={selectedListingOrder}
            questions={listingQuestions}
            hasMoreQuestions={hasMoreQuestions}
            loadingMoreQuestions={loadingMoreQuestions}
            user={user}
            isAdmin={isAdmin}
            backLabel={
              returnRoute === 'activity'
                ? 'Back to My Activity'
                : 'Back to Verified Inventory'
            }
            onBack={() => {
              setSelectedListingId(null);
              setActiveRoute(returnRoute);
            }}
            onOpenInspectionDesk={() => {
              setSelectedListingId(null);
              setActiveRoute('admin');
            }}
            onOpenActivity={() => {
              setSelectedListingId(null);
              setActiveRoute('activity');
            }}
            onSignIn={handleSignIn}
            onOpenCheckout={handleOpenCheckout}
            onAskQuestion={handleAskQuestion}
            onAnswerQuestion={handleAnswerQuestion}
            onLoadMoreQuestions={() => void handleLoadMoreQuestions()}
            onCompleteSale={handleCompleteOrderOrListing}
            onCancelReservation={handleCancelOrderOrListing}
          />
        ) : (
          <>
            {activeRoute === 'marketplace' && (
              <MarketplaceView
                listings={displayListings}
                loading={listingsLoading}
                showingPreviewCatalog={showingPreviewCatalog}
                totalVerifiedCount={totalVerifiedCount}
                hasMore={catalogHasMore}
                loadingMore={catalogLoadingMore}
                selectedCategory={catalogCategory}
                selectedCondition={catalogCondition}
                sortBy={catalogSort}
                onCategoryChange={(cat) => setCatalogCategory(cat)}
                onConditionChange={(cond) => setCatalogCondition(cond)}
                onSortByChange={(sort) => setCatalogSort(sort)}
                onLoadMore={() =>
                  void fetchCatalogPage({ reset: false, cursor: catalogCursor })
                }
                onSelectListing={(item) => {
                  setReturnRoute('marketplace');
                  setSelectedListingId(item.id);
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                }}
                onGoToSell={() => {
                  setSelectedListingId(null);
                  setActiveRoute('sell');
                }}
              />
            )}

            {activeRoute === 'sell' && (
              <SellItemView
                user={user}
                editingListing={editingListing}
                editingGalleryImages={
                  editingListing ? listingGalleryCache[editingListing.id] : undefined
                }
                sellerPayout={sellerPayout}
                onCancelEdit={() => {
                  setEditingListing(null);
                  setActiveRoute('activity');
                }}
                onGoToActivity={() => {
                  setEditingListing(null);
                  setSelectedListingId(null);
                  setActiveRoute('activity');
                }}
                onSignIn={handleSignIn}
                onSubmitListing={handleSubmitListing}
              />
            )}

            {activeRoute === 'activity' && (
              <MyActivityView
                user={user}
                listings={displayListings}
                orders={mergedOrders}
                sellerPayout={sellerPayout}
                buyerPins={buyerPins}
                onSignIn={handleSignIn}
                onSelectListing={(item) => {
                  setReturnRoute('activity');
                  setSelectedListingId(item.id);
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                }}
                onEditListing={(item) => {
                  setEditingListing(item);
                  setActiveRoute('sell');
                }}
                onDeleteListing={handleDeleteListing}
                onSavePayout={handleSaveSellerPayout}
                onConfirmDelivery={handleConfirmDelivery}
                onFreezeDispute={handleFreezeDispute}
                onCompleteOrder={handleCompleteOrder}
                onCancelOrder={handleCancelOrder}
              />
            )}

            {activeRoute === 'admin' && (
              <AdminReviewView
                user={user}
                isAdmin={isAdmin}
                listings={displayListings}
                orders={mergedOrders}
                sellerPayouts={adminSellerPayouts}
                listingGalleryCache={listingGalleryCache}
                mediaLoadingId={mediaLoadingId}
                showingPreviewCatalog={showingPreviewCatalog}
                filterTab={adminFilterTab}
                onFilterTabChange={(tab) => setAdminFilterTab(tab)}
                escrowTab={adminEscrowTab}
                onEscrowTabChange={(tab) => setAdminEscrowTab(tab)}
                counts={adminCounts}
                listingsHasMore={adminListingsHasMore}
                listingsLoadingMore={adminListingsLoadingMore}
                onLoadMoreListings={() =>
                  void fetchAdminListingsPage({
                    tab: adminFilterTab,
                    reset: false,
                    cursor: adminListingsCursor,
                  })
                }
                ordersHasMore={adminOrdersHasMore}
                ordersLoadingMore={adminOrdersLoadingMore}
                onLoadMoreOrders={() =>
                  void fetchAdminOrdersPage({
                    tab: adminEscrowTab,
                    reset: false,
                    cursor: adminOrdersCursor,
                  })
                }
                refreshingQueues={adminRefreshing}
                onRefreshQueues={() => void refreshAdminWorkspace()}
                onInspectListing={(item) => {
                  void ensureListingMediaLoaded(item);
                  void ensureSellerPayoutLoaded(item.sellerId);
                }}
                onSelectOrder={(order) => {
                  void ensureSellerPayoutLoaded(order.sellerId);
                }}
                onSignIn={handleSignIn}
                onSeedCatalog={handleSeedCatalog}
                onApproveListing={handleApproveListing}
                onRejectListing={handleRejectListing}
                onUpdateEscrowStage={handleUpdateEscrowStage}
                onReleaseEscrow={handleReleaseEscrow}
                onRefundDispute={handleRefundDispute}
              />
            )}
          </>
        )}
      </main>

      <EscrowCheckoutSheet
        open={checkoutOpen}
        onOpenChange={(nextOpen) => {
          setCheckoutOpen(nextOpen);
          if (!nextOpen) {
            setResumedReceipt(null);
          }
        }}
        listing={checkoutListing}
        resumedReceipt={resumedReceipt}
        onFinalizeOrder={handleFinalizeEscrowOrder}
        onGoToActivity={() => {
          setSelectedListingId(null);
          setActiveRoute('activity');
        }}
      />

      <footer className="border-t border-border bg-card">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-muted-foreground">
          <span>bexxchange · Verified Student Marketplace & Escrow</span>
          <div className="flex items-center gap-6">
            <button
              type="button"
              onClick={() => {
                setSelectedListingId(null);
                setActiveRoute('marketplace');
              }}
              className="hover:text-foreground transition-colors cursor-pointer"
            >
              Browse Verified
            </button>
            <button
              type="button"
              onClick={() => {
                setSelectedListingId(null);
                setActiveRoute('sell');
              }}
              className="hover:text-foreground transition-colors cursor-pointer"
            >
              Submit Item
            </button>
            <button
              type="button"
              onClick={() => {
                setSelectedListingId(null);
                setActiveRoute('admin');
              }}
              className="hover:text-foreground transition-colors cursor-pointer"
            >
              Inspection Desk
            </button>
          </div>
        </div>
      </footer>

      <Toaster position="bottom-right" />
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <APIProvider
        apiKey={GOOGLE_MAPS_API_KEY}
        language="en"
        region="NG"
      >
        <MarketplaceApp />
      </APIProvider>
    </ErrorBoundary>
  );
}
