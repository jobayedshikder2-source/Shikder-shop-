import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  type Unsubscribe,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {getDownloadURL, ref, uploadBytes} from 'firebase/storage';
import type {User} from 'firebase/auth';
import {
  BOOTSTRAPPED_ADMIN_EMAIL,
  db,
  handleFirestoreError,
  OperationType,
  storage,
} from '../lib/firebase';
import {getInstagramUrl, sanitizeAppOrHttpUrl, sanitizeHttpUrl} from '../lib/bd-locations';
import {
  DEFAULT_PAYMENT_SETTINGS,
  DEFAULT_SHIPPING_SETTINGS,
  DEFAULT_WEBSITE_SETTINGS,
  SEED_BANNERS,
  SEED_BRANDS,
  SEED_CATEGORIES,
  SEED_COUPONS,
  SEED_PRODUCTS,
} from '../data/seedCatalog';
import type {
  AdminLog,
  Banner,
  Brand,
  CartItem,
  Category,
  Coupon,
  CustomerShippingInfo,
  EmailLogEntry,
  NotificationItem,
  Order,
  OrderItemSnapshot,
  OrderStatus,
  OrderVerificationStatus,
  PaymentMethod,
  PaymentSettings,
  PaymentStatus,
  Product,
  RefundRecord,
  ReturnRequest,
  Review,
  ShippingSettings,
  UserProfile,
  WebsiteSettings,
} from '../types/ecommerce';

export function isBootstrappedAdminUser(user: User | null): boolean {
  return Boolean(user && user.email === BOOTSTRAPPED_ADMIN_EMAIL && user.emailVerified);
}

function toEpochMs(value: unknown): number {
  if (!value) return 0;
  if (typeof value === 'string') {
    const t = Date.parse(value);
    return Number.isNaN(t) ? 0 : t;
  }
  if (typeof value === 'number') return value;
  if (typeof value === 'object' && 'toMillis' in value && typeof (value as {toMillis: () => number}).toMillis === 'function') {
    return (value as {toMillis: () => number}).toMillis();
  }
  if (typeof value === 'object' && 'seconds' in value && typeof (value as {seconds: number}).seconds === 'number') {
    return (value as {seconds: number}).seconds * 1000;
  }
  return 0;
}

function sortByCreatedAtDesc<T extends {createdAt?: unknown}>(items: T[]): T[] {
  return [...items].sort((a, b) => toEpochMs(b.createdAt) - toEpochMs(a.createdAt));
}

const inFlightProfileSaves = new Map<string, Promise<UserProfile>>();

function resolveUserProvider(user: User, fallback?: string): string {
  const providerId = user.providerData?.find((p) => Boolean(p?.providerId))?.providerId;
  return (providerId || fallback || 'password').trim().slice(0, 40) || 'password';
}

export function ensureUserProfile(user: User): Promise<UserProfile> {
  const existingPromise = inFlightProfileSaves.get(user.uid);
  if (existingPromise) {
    return existingPromise;
  }

  const savePromise = (async (): Promise<UserProfile> => {
    const path = `users/${user.uid}`;
    try {
      const userRef = doc(db, 'users', user.uid);
      const snap = await getDoc(userRef);
      const isBootstrapAdmin = isBootstrappedAdminUser(user);

      if (isBootstrapAdmin) {
        const adminRef = doc(db, 'admins', user.uid);
        const adminSnap = await getDoc(adminRef);
        if (!adminSnap.exists()) {
          await setDoc(adminRef, {
            uid: user.uid,
            email: (user.email || BOOTSTRAPPED_ADMIN_EMAIL).trim().slice(0, 200),
            role: 'admin',
            createdAt: serverTimestamp(),
          });
        }
      }

      const existingData = snap.exists() ? (snap.data() as UserProfile) : undefined;
      const safeDisplayName =
        (
          user.displayName ||
          existingData?.displayName ||
          existingData?.name ||
          user.email?.split('@')[0] ||
          user.phoneNumber ||
          'Customer'
        )
          .trim()
          .slice(0, 120) || 'Customer';
      const safeName = (existingData?.name || safeDisplayName).trim().slice(0, 120) || 'Customer';
      const safeEmail = (
        user.email ||
        existingData?.email ||
        `${user.uid.slice(0, 12)}@user.shikdershop.bd`
      )
        .trim()
        .slice(0, 200);
      const safePhone = user.phoneNumber
        ? user.phoneNumber.trim().slice(0, 20)
        : existingData?.phone?.trim().slice(0, 20);
      const safePhoto = (user.photoURL ?? existingData?.photoURL ?? '').trim().slice(0, 500);
      const safeProvider = resolveUserProvider(user, existingData?.provider);

      let resolvedRole: 'customer' | 'admin' = existingData?.role === 'admin' ? 'admin' : 'customer';
      if (isBootstrapAdmin) {
        resolvedRole = 'admin';
      } else if (resolvedRole !== 'admin') {
        const adminSnap = await getDoc(doc(db, 'admins', user.uid)).catch(() => null);
        if (adminSnap?.exists()) {
          resolvedRole = 'admin';
        }
      }

      if (!snap.exists()) {
        const createPayload: Record<string, unknown> = {
          uid: user.uid,
          name: safeName,
          displayName: safeDisplayName,
          email: safeEmail,
          ...(safePhone ? {phone: safePhone} : {}),
          photoURL: safePhoto,
          provider: safeProvider,
          role: resolvedRole,
          pushEnabled: false,
          createdAt: serverTimestamp(),
          lastLoginAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };

        await setDoc(userRef, createPayload, {merge: true});

        const welcomeRef = doc(db, 'notifications', `welcome-${user.uid}`);
        const welcomeSnap = await getDoc(welcomeRef).catch(() => null);
        if (!welcomeSnap?.exists()) {
          await setDoc(welcomeRef, {
            userId: user.uid,
            targetRole: 'customer',
            title: 'Welcome to SHIKDER SHOP',
            body: 'Enjoy Cash on Delivery across 64 districts and use SHIKDER250 for ৳250 off.',
            type: 'welcome',
            isRead: false,
            link: '/products',
            createdAt: serverTimestamp(),
          }).catch(() => {});
        }

        return {
          uid: user.uid,
          name: safeName,
          displayName: safeDisplayName,
          email: safeEmail,
          ...(safePhone ? {phone: safePhone} : {}),
          photoURL: safePhoto,
          provider: safeProvider,
          role: resolvedRole,
          pushEnabled: false,
        };
      }

      const mergePayload: Record<string, unknown> = {
        name: safeName,
        displayName: safeDisplayName,
        email: safeEmail,
        photoURL: safePhoto,
        provider: safeProvider,
        lastLoginAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (safePhone && !existingData?.phone) {
        mergePayload.phone = safePhone;
      }
      if (isBootstrapAdmin && existingData?.role !== 'admin') {
        mergePayload.role = 'admin';
      }

      await setDoc(userRef, mergePayload, {merge: true});

      return {
        ...existingData,
        uid: user.uid,
        name: safeName,
        displayName: safeDisplayName,
        email: safeEmail,
        ...(safePhone ? {phone: safePhone} : {}),
        photoURL: safePhoto,
        provider: safeProvider,
        role: resolvedRole,
      };
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    } finally {
      inFlightProfileSaves.delete(user.uid);
    }
  })();

  inFlightProfileSaves.set(user.uid, savePromise);
  return savePromise;
}

export async function updateCustomerProfile(
  uid: string,
  updates: Partial<Pick<UserProfile, 'name' | 'email' | 'phone' | 'photoURL' | 'division' | 'district' | 'upazila' | 'area' | 'fullAddress' | 'pushEnabled' | 'fcmToken'>>
) {
  const path = `users/${uid}`;
  try {
    const cleanUpdates: Record<string, unknown> = {};
    if (updates.name !== undefined) cleanUpdates.name = updates.name.trim().slice(0, 120) || 'Customer';
    if (updates.email !== undefined) cleanUpdates.email = updates.email.trim().slice(0, 200);
    if (updates.phone !== undefined) cleanUpdates.phone = updates.phone.trim().slice(0, 20);
    if (updates.photoURL !== undefined) cleanUpdates.photoURL = updates.photoURL.trim().slice(0, 500);
    if (updates.division !== undefined) cleanUpdates.division = updates.division.trim().slice(0, 60);
    if (updates.district !== undefined) cleanUpdates.district = updates.district.trim().slice(0, 60);
    if (updates.upazila !== undefined) cleanUpdates.upazila = updates.upazila.trim().slice(0, 80);
    if (updates.area !== undefined) cleanUpdates.area = updates.area.trim().slice(0, 100);
    if (updates.fullAddress !== undefined) cleanUpdates.fullAddress = updates.fullAddress.trim().slice(0, 300);
    if (updates.pushEnabled !== undefined) cleanUpdates.pushEnabled = Boolean(updates.pushEnabled);
    if (updates.fcmToken !== undefined) cleanUpdates.fcmToken = updates.fcmToken.trim().slice(0, 500);

    await updateDoc(doc(db, 'users', uid), {
      ...cleanUpdates,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function seedInitialCatalogIfEmpty(user: User): Promise<boolean> {
  if (!isBootstrappedAdminUser(user)) return false;
  try {
    const existingProducts = await getDocs(query(collection(db, 'products'), limit(1)));
    if (!existingProducts.empty) return false;

    const batch = writeBatch(db);
    for (const cat of SEED_CATEGORIES) {
      batch.set(doc(db, 'categories', cat.id), {
        name: cat.name,
        nameBn: cat.nameBn || '',
        slug: cat.slug,
        icon: cat.icon || 'tag',
        sortOrder: cat.sortOrder,
        isActive: cat.isActive,
      });
    }
    for (const brand of SEED_BRANDS) {
      batch.set(doc(db, 'brands', brand.id), {
        name: brand.name,
        slug: brand.slug,
        isActive: brand.isActive,
      });
    }
    for (const prod of SEED_PRODUCTS) {
      const {id, ...rest} = prod;
      batch.set(doc(db, 'products', id), {
        ...rest,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    for (const banner of SEED_BANNERS) {
      const {id, ...rest} = banner;
      batch.set(doc(db, 'banners', id), rest);
    }
    for (const coupon of SEED_COUPONS) {
      const {id, ...rest} = coupon;
      batch.set(doc(db, 'coupons', id), rest);
    }
    batch.set(doc(db, 'settings', 'shipping'), {
      key: 'shipping',
      data: DEFAULT_SHIPPING_SETTINGS,
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(db, 'settings', 'payments'), {
      key: 'payments',
      data: DEFAULT_PAYMENT_SETTINGS,
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(db, 'settings', 'website'), {
      key: 'website',
      data: DEFAULT_WEBSITE_SETTINGS,
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(db, 'admin_logs', `init-${Date.now()}`), {
      adminUid: user.uid,
      adminEmail: user.email || '',
      action: 'CATALOG_INITIALIZED',
      targetCollection: 'products',
      targetId: 'seed-batch',
      summary: 'Initialized starter Bangladesh catalog, categories, brands, coupons, and settings.',
      createdAt: serverTimestamp(),
    });
    await batch.commit();
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'products');
  }
}

export async function fetchStorefrontCatalog(includeInactive = false) {
  try {
    const prodQuery = includeInactive
      ? query(collection(db, 'products'))
      : query(collection(db, 'products'), where('isActive', '==', true));
    const catQuery = includeInactive
      ? query(collection(db, 'categories'))
      : query(collection(db, 'categories'), where('isActive', '==', true));
    const brandQuery = includeInactive
      ? query(collection(db, 'brands'))
      : query(collection(db, 'brands'), where('isActive', '==', true));
    const bannerQuery = includeInactive
      ? query(collection(db, 'banners'))
      : query(collection(db, 'banners'), where('isActive', '==', true));

    const [prodSnap, catSnap, brandSnap, bannerSnap, shipSnap, paySnap, webSnap] = await Promise.all([
      getDocs(prodQuery),
      getDocs(catQuery),
      getDocs(brandQuery),
      getDocs(bannerQuery),
      getDoc(doc(db, 'settings', 'shipping')).catch(() => null),
      getDoc(doc(db, 'settings', 'payments')).catch(() => null),
      getDoc(doc(db, 'settings', 'website')).catch(() => null),
    ]);

    const products = sortByCreatedAtDesc(
      prodSnap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<Product, 'id'>)}))
    );
    const categories = catSnap.docs
      .map((d) => ({id: d.id, ...(d.data() as Omit<Category, 'id'>)}))
      .sort((a, b) => (a.sortOrder ?? 99) - (b.sortOrder ?? 99));
    const brands = brandSnap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<Brand, 'id'>)}));
    const banners = bannerSnap.docs
      .map((d) => ({id: d.id, ...(d.data() as Omit<Banner, 'id'>)}))
      .sort((a, b) => (a.sortOrder ?? 99) - (b.sortOrder ?? 99));

    const shippingSettings: ShippingSettings = shipSnap?.exists()
      ? (shipSnap.data().data as ShippingSettings)
      : DEFAULT_SHIPPING_SETTINGS;
    const paymentSettings: PaymentSettings = paySnap?.exists()
      ? (paySnap.data().data as PaymentSettings)
      : DEFAULT_PAYMENT_SETTINGS;
    const rawWeb = webSnap?.exists()
      ? (webSnap.data().data as Partial<WebsiteSettings>)
      : {};
    const websiteSettings: WebsiteSettings = {
      ...DEFAULT_WEBSITE_SETTINGS,
      ...rawWeb,
      supportPhone:
        rawWeb.supportPhone && rawWeb.supportPhone !== '+880 1700-000000'
          ? rawWeb.supportPhone
          : DEFAULT_WEBSITE_SETTINGS.supportPhone,
      whatsappNumber: rawWeb.whatsappNumber || DEFAULT_WEBSITE_SETTINGS.whatsappNumber,
      supportEmail:
        rawWeb.supportEmail && rawWeb.supportEmail !== 'support@shikdershop.com.bd'
          ? rawWeb.supportEmail
          : DEFAULT_WEBSITE_SETTINGS.supportEmail,
      address:
        rawWeb.address && rawWeb.address !== 'House 14, Road 6, Banani, Dhaka 1213, Bangladesh'
          ? rawWeb.address
          : DEFAULT_WEBSITE_SETTINGS.address,
      instagramUrl: rawWeb.instagramUrl || DEFAULT_WEBSITE_SETTINGS.instagramUrl,
    };

    return {
      products,
      categories,
      brands,
      banners,
      shippingSettings,
      paymentSettings,
      websiteSettings,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'products');
  }
}

export async function fetchUserCart(uid: string): Promise<CartItem[]> {
  try {
    const snap = await getDoc(doc(db, 'carts', uid));
    if (!snap.exists()) return [];
    return (snap.data().items as CartItem[]) || [];
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `carts/${uid}`);
  }
}

export async function saveUserCart(uid: string, items: CartItem[]) {
  try {
    await setDoc(doc(db, 'carts', uid), {
      uid,
      items: items.slice(0, 50),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `carts/${uid}`);
  }
}

export async function fetchUserWishlist(uid: string): Promise<string[]> {
  try {
    const snap = await getDoc(doc(db, 'wishlists', uid));
    if (!snap.exists()) return [];
    return (snap.data().productIds as string[]) || [];
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `wishlists/${uid}`);
  }
}

export async function saveUserWishlist(uid: string, productIds: string[]) {
  try {
    await setDoc(doc(db, 'wishlists', uid), {
      uid,
      productIds: productIds.slice(0, 100),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `wishlists/${uid}`);
  }
}

export async function validateCouponOnFirestore(code: string, subtotal: number): Promise<{valid: boolean; discount: number; message: string; coupon?: Coupon}> {
  const normalized = code.trim().toUpperCase();
  if (!normalized || !/^[A-Z0-9_-]+$/.test(normalized)) {
    return {valid: false, discount: 0, message: 'Enter a valid coupon code'};
  }
  try {
    const snap = await getDoc(doc(db, 'coupons', normalized));
    if (!snap.exists()) {
      return {valid: false, discount: 0, message: 'Coupon code not found'};
    }
    const coupon = {id: snap.id, ...(snap.data() as Omit<Coupon, 'id'>)};
    if (!coupon.isActive) {
      return {valid: false, discount: 0, message: 'This coupon is currently inactive'};
    }
    if (coupon.expiresAt && new Date(coupon.expiresAt).getTime() < Date.now()) {
      return {valid: false, discount: 0, message: 'This coupon has expired'};
    }
    if (coupon.usageLimit && coupon.usageLimit > 0 && coupon.usedCount >= coupon.usageLimit) {
      return {valid: false, discount: 0, message: 'Coupon usage limit reached'};
    }
    if (subtotal < coupon.minPurchase) {
      return {valid: false, discount: 0, message: `Minimum order of ৳${coupon.minPurchase.toLocaleString('en-US')} required`};
    }
    let discount = coupon.type === 'percentage' ? Math.round((subtotal * coupon.value) / 100) : coupon.value;
    if (coupon.maxDiscount && coupon.maxDiscount > 0) {
      discount = Math.min(discount, coupon.maxDiscount);
    }
    discount = Math.min(discount, subtotal);
    return {valid: true, discount, message: `${normalized} applied (-৳${discount.toLocaleString('en-US')})`, coupon};
  } catch {
    return {valid: false, discount: 0, message: 'Invalid or unavailable coupon code'};
  }
}

export interface CreateOrderResult {
  order: Order;
  alreadyExisted: boolean;
}

export interface OrderVerificationResult {
  status: OrderVerificationStatus;
  kind: 'ok' | 'network_error' | 'verification_error';
  message: string;
  order?: Order;
}

function isLikelyNetworkError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as {code?: unknown}).code || '').toLowerCase()
      : '';
  return (
    code === 'unavailable' ||
    code === 'deadline-exceeded' ||
    msg.includes('client is offline') ||
    msg.includes('network') ||
    msg.includes('failed to fetch') ||
    msg.includes('load failed') ||
    msg.includes('fetch') ||
    msg.includes('timed out')
  );
}

export async function createTransactionalOrder(params: {
  uid: string;
  idempotencyKey: string;
  customerInfo: CustomerShippingInfo;
  cartItems: CartItem[];
  couponCode?: string;
  paymentMethod: PaymentMethod;
}): Promise<CreateOrderResult> {
  const {uid, idempotencyKey, customerInfo, cartItems, couponCode, paymentMethod} = params;
  if (!cartItems.length) {
    throw new Error('Your cart is empty');
  }

  const orderNumber = `ORD-${new Date().getFullYear()}-${Math.floor(100000 + Math.random() * 900000)}`;
  const orderRef = doc(db, 'orders', idempotencyKey);

  try {
    const result = await runTransaction(db, async (tx) => {
      const existingOrderSnap = await tx.get(orderRef);
      if (existingOrderSnap.exists()) {
        const existingData = existingOrderSnap.data() as Omit<Order, 'id'>;
        if (existingData.userId !== uid) {
          throw new Error('Order ID belongs to another session. Starting a fresh checkout reference.');
        }
        return {
          alreadyExisted: true,
          order: {
            id: existingOrderSnap.id,
            ...existingData,
          } as Order,
        };
      }

      const shipSnap = await tx.get(doc(db, 'settings', 'shipping'));
      const shipCfg: ShippingSettings = shipSnap.exists()
        ? (shipSnap.data().data as ShippingSettings)
        : DEFAULT_SHIPPING_SETTINGS;

      const uniqueProductIds = Array.from(new Set(cartItems.map((item) => item.productId)));
      const productSnaps = await Promise.all(
        uniqueProductIds.map((pid) => tx.get(doc(db, 'products', pid)))
      );
      const productMap = new Map<string, Product>();
      for (const snap of productSnaps) {
        if (snap.exists()) {
          productMap.set(snap.id, snap.data() as Product);
        }
      }

      const normalizedCode = couponCode?.trim().toUpperCase() || '';
      const couponRef = normalizedCode ? doc(db, 'coupons', normalizedCode) : null;
      const couponSnap = couponRef ? await tx.get(couponRef) : null;

      // Aggregate quantities per productId so multi-variant lines never collide
      const totalQtyByProduct = new Map<string, number>();
      for (const cartItem of cartItems) {
        totalQtyByProduct.set(
          cartItem.productId,
          (totalQtyByProduct.get(cartItem.productId) || 0) + cartItem.quantity
        );
      }

      const stockUpdates: {ref: ReturnType<typeof doc>; newStock: number; newSold: number}[] = [];
      for (const [productId, totalQty] of totalQtyByProduct.entries()) {
        const prod = productMap.get(productId);
        if (!prod) {
          throw new Error(`Product ${productId} is no longer available.`);
        }
        if (!prod.isActive) {
          throw new Error(`${prod.name} is currently unavailable.`);
        }
        if (prod.stockQuantity < totalQty) {
          throw new Error(`Insufficient stock for ${prod.name}. Only ${prod.stockQuantity} remaining.`);
        }
        stockUpdates.push({
          ref: doc(db, 'products', productId),
          newStock: prod.stockQuantity - totalQty,
          newSold: (prod.soldCount || 0) + totalQty,
        });
      }

      let subtotal = 0;
      const snapshots: OrderItemSnapshot[] = [];
      for (const cartItem of cartItems) {
        const prod = productMap.get(cartItem.productId)!;
        const unitPrice =
          prod.discountedPrice && prod.discountedPrice > 0 && prod.discountedPrice < prod.regularPrice
            ? prod.discountedPrice
            : prod.regularPrice;
        const lineTotal = unitPrice * cartItem.quantity;
        subtotal += lineTotal;

        const variantParts = [cartItem.color, cartItem.size].filter(Boolean);
        snapshots.push({
          productId: cartItem.productId,
          name: prod.name,
          slug: prod.slug,
          image: prod.images?.[0] || '',
          sku: prod.sku,
          variantLabel: variantParts.length ? variantParts.join(' · ') : 'Standard',
          unitPrice,
          quantity: cartItem.quantity,
          lineTotal,
        });
      }

      let discountAmount = 0;
      let couponRefToUpdate: ReturnType<typeof doc> | null = null;
      let nextUsedCount = 0;

      if (couponRef && couponSnap?.exists()) {
        const coupon = couponSnap.data() as Coupon;
        const notExpired = !coupon.expiresAt || new Date(coupon.expiresAt).getTime() >= Date.now();
        const underLimit = !coupon.usageLimit || coupon.usageLimit === 0 || (coupon.usedCount || 0) < coupon.usageLimit;
        if (coupon.isActive && notExpired && underLimit && subtotal >= coupon.minPurchase) {
          let calc = coupon.type === 'percentage' ? Math.round((subtotal * coupon.value) / 100) : coupon.value;
          if (coupon.maxDiscount && coupon.maxDiscount > 0) calc = Math.min(calc, coupon.maxDiscount);
          discountAmount = Math.min(calc, subtotal);
          couponRefToUpdate = couponRef;
          nextUsedCount = (coupon.usedCount || 0) + 1;
        }
      }

      const isDhaka = customerInfo.division.toLowerCase() === 'dhaka' && customerInfo.district.toLowerCase() === 'dhaka';
      let deliveryCharge = isDhaka ? shipCfg.dhakaFee : shipCfg.outsideDhakaFee;
      if (isDhaka && shipCfg.freeDhakaThreshold > 0 && subtotal >= shipCfg.freeDhakaThreshold) {
        deliveryCharge = 0;
      }

      // Guarantee totalAmount > 0 AND totalAmount == (subtotal - discountAmount + deliveryCharge)
      const maxAllowedDiscount = deliveryCharge > 0 ? subtotal : Math.max(0, subtotal - 1);
      discountAmount = Math.min(discountAmount, maxAllowedDiscount);
      const totalAmount = subtotal - discountAmount + deliveryCharge;

      const safeCustomerInfo: CustomerShippingInfo = {
        fullName: customerInfo.fullName.trim().slice(0, 120),
        phone: customerInfo.phone.trim().slice(0, 20),
        email: customerInfo.email.trim().slice(0, 200),
        division: customerInfo.division.trim().slice(0, 60),
        district: customerInfo.district.trim().slice(0, 60),
        upazila: customerInfo.upazila.trim().slice(0, 80),
        area: customerInfo.area.trim().slice(0, 100),
        fullAddress: customerInfo.fullAddress.trim().slice(0, 300),
        instructions: (customerInfo.instructions || '').trim().slice(0, 240),
      };

      const nowIso = new Date().toISOString();
      const timeline = [
        {
          status: 'Pending',
          note: `Order placed via ${paymentMethod.toUpperCase()}`,
          timestamp: nowIso,
          actor: safeCustomerInfo.fullName,
        },
      ];

      for (const upd of stockUpdates) {
        tx.update(upd.ref, {
          stockQuantity: upd.newStock,
          soldCount: upd.newSold,
          updatedAt: serverTimestamp(),
        });
      }

      if (couponRefToUpdate) {
        tx.update(couponRefToUpdate, {usedCount: nextUsedCount});
      }

      const orderDocData = {
        orderNumber,
        idempotencyKey,
        userId: uid,
        customerInfo: safeCustomerInfo,
        items: snapshots,
        subtotal,
        discountAmount,
        couponCode: normalizedCode.slice(0, 40),
        deliveryCharge,
        totalAmount,
        paymentMethod,
        paymentStatus: 'unpaid' as PaymentStatus,
        orderStatus: 'Pending' as OrderStatus,
        verificationStatus: 'Verification Pending' as OrderVerificationStatus,
        verificationMessage: 'Order created in Firestore. Verifying order details...',
        trackingCode: '',
        timeline,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };

      tx.set(orderRef, orderDocData);
      tx.set(doc(db, 'notifications', `ord-${idempotencyKey}`), {
        userId: uid,
        targetRole: 'customer',
        title: `Order ${orderNumber} Confirmed`.slice(0, 140),
        body: `Your order of ৳${totalAmount.toLocaleString('en-US')} is pending dispatch.`.slice(0, 500),
        type: 'order',
        isRead: false,
        link: `/orders/${idempotencyKey}`.slice(0, 200),
        createdAt: serverTimestamp(),
      });
      tx.set(doc(db, 'carts', uid), {
        uid,
        items: [],
        updatedAt: serverTimestamp(),
      });

      return {
        alreadyExisted: false,
        order: {
          id: idempotencyKey,
          ...orderDocData,
          createdAt: nowIso,
          updatedAt: nowIso,
        } as Order,
      };
    });

    return result;
  } catch (error) {
    if (
      error instanceof Error &&
      (error.message.includes('Insufficient stock') ||
        error.message.includes('unavailable') ||
        error.message.includes('Order ID belongs'))
    ) {
      throw error;
    }
    handleFirestoreError(error, OperationType.WRITE, `orders/${idempotencyKey}`);
  }
}

export async function verifySavedOrderById(params: {
  uid: string;
  orderId: string;
  idToken?: string;
}): Promise<OrderVerificationResult> {
  const {uid, orderId} = params;
  const orderRef = doc(db, 'orders', orderId);

  let savedSnap;
  try {
    savedSnap = await getDocFromServer(orderRef);
  } catch (err) {
    if (isLikelyNetworkError(err)) {
      return {
        status: 'Verification Pending',
        kind: 'network_error',
        message:
          'Your order was created, but Firestore could not be reached right now due to a network error. Your order is preserved—retry verification once connected.',
      };
    }
    return {
      status: 'Verification Failed',
      kind: 'verification_error',
      message: err instanceof Error ? err.message : 'Unable to confirm saved order record from Firestore.',
    };
  }

  if (!savedSnap.exists()) {
    return {
      status: 'Verification Failed',
      kind: 'verification_error',
      message: `Saved order document ${orderId} was not found in Firestore.`,
    };
  }

  const savedOrder = {id: savedSnap.id, ...(savedSnap.data() as Omit<Order, 'id'>)} as Order;

  const expectedTotal = savedOrder.subtotal - savedOrder.discountAmount + savedOrder.deliveryCharge;
  const integrityValid =
    savedOrder.userId === uid &&
    savedOrder.idempotencyKey === orderId &&
    Array.isArray(savedOrder.items) &&
    savedOrder.items.length >= 1 &&
    savedOrder.totalAmount > 0 &&
    savedOrder.totalAmount === expectedTotal;

  if (!integrityValid) {
    const failureMsg = 'Saved order data failed integrity verification checks.';
    await updateDoc(orderRef, {
      verificationStatus: 'Verification Failed' as OrderVerificationStatus,
      verificationMessage: failureMsg,
      updatedAt: serverTimestamp(),
    }).catch(() => {});
    return {
      status: 'Verification Failed',
      kind: 'verification_error',
      message: failureMsg,
      order: {
        ...savedOrder,
        verificationStatus: 'Verification Failed',
        verificationMessage: failureMsg,
      },
    };
  }

  let verifyRes: Response;
  try {
    const token = params.idToken || (await import('../lib/firebase').then((m) => m.auth.currentUser?.getIdToken())) || '';
    verifyRes = await fetch('/api/checkout/verify', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? {Authorization: `Bearer ${token}`} : {}),
      },
      body: JSON.stringify({
        orderId: savedOrder.id,
        orderNumber: savedOrder.orderNumber,
        idempotencyKey: savedOrder.idempotencyKey,
        totalAmount: savedOrder.totalAmount,
        customerInfo: savedOrder.customerInfo,
        items: savedOrder.items.map((item) => ({
          productId: item.productId,
          quantity: item.quantity,
        })),
        couponCode: savedOrder.couponCode || '',
        paymentMethod: savedOrder.paymentMethod,
      }),
    });
  } catch {
    return {
      status: 'Verification Pending',
      kind: 'network_error',
      message:
        'Your order is saved in Firestore, but a network error interrupted server verification. Do not re-submit your order—use Retry Verification.',
      order: savedOrder,
    };
  }

  const contentType = verifyRes.headers.get('content-type') || '';
  if (verifyRes.status >= 500 || !contentType.includes('application/json')) {
    return {
      status: 'Verification Pending',
      kind: 'network_error',
      message:
        'Your order is saved, but the verification endpoint is temporarily unavailable. Your order is preserved—please retry verification shortly.',
      order: savedOrder,
    };
  }

  const verifyBody = (await verifyRes.json().catch(() => ({}))) as {
    ok?: boolean;
    verified?: boolean;
    error?: string;
    verifiedAt?: string;
  };

  if (!verifyRes.ok || !verifyBody.ok || !verifyBody.verified) {
    const failureMsg = verifyBody.error || 'Server verification rejected the order details.';
    await updateDoc(orderRef, {
      verificationStatus: 'Verification Failed' as OrderVerificationStatus,
      verificationMessage: failureMsg.slice(0, 300),
      updatedAt: serverTimestamp(),
    }).catch(() => {});
    return {
      status: 'Verification Failed',
      kind: 'verification_error',
      message: failureMsg,
      order: {
        ...savedOrder,
        verificationStatus: 'Verification Failed',
        verificationMessage: failureMsg,
      },
    };
  }

  const verifiedMsg = 'Order saved in Firestore and verified.';
  await updateDoc(orderRef, {
    verificationStatus: 'Verified' as OrderVerificationStatus,
    verificationMessage: verifiedMsg,
    verifiedAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  }).catch(() => {});

  return {
    status: 'Verified',
    kind: 'ok',
    message: verifiedMsg,
    order: {
      ...savedOrder,
      verificationStatus: 'Verified',
      verificationMessage: verifiedMsg,
      verifiedAt: verifyBody.verifiedAt || new Date().toISOString(),
    },
  };
}

export async function placeTransactionalOrder(params: {
  uid: string;
  idempotencyKey: string;
  customerInfo: CustomerShippingInfo;
  cartItems: CartItem[];
  couponCode?: string;
  paymentMethod: PaymentMethod;
  idToken?: string;
}): Promise<Order> {
  const {order} = await createTransactionalOrder(params);
  return order;
}

export async function fetchCustomerOrders(uid: string): Promise<Order[]> {
  try {
    const q = query(collection(db, 'orders'), where('userId', '==', uid));
    const snap = await getDocs(q);
    return sortByCreatedAtDesc(
      snap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<Order, 'id'>)}))
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'orders');
  }
}

export async function fetchOrderById(orderId: string): Promise<Order | null> {
  try {
    const snap = await getDoc(doc(db, 'orders', orderId));
    if (!snap.exists()) return null;
    return {id: snap.id, ...(snap.data() as Omit<Order, 'id'>)};
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `orders/${orderId}`);
  }
}

export function subscribeToUserOrders(
  uid: string,
  onOrders: (orders: Order[]) => void,
  onError?: (error: Error) => void
): Unsubscribe {
  const cleanUid = uid.trim();
  if (!cleanUid) {
    onOrders([]);
    return () => {};
  }
  const ordersQ = query(collection(db, 'orders'), where('userId', '==', cleanUid), limit(100));
  return onSnapshot(
    ordersQ,
    (snap) => {
      const orders = sortByCreatedAtDesc(
        snap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<Order, 'id'>)}))
      );
      onOrders(orders);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, 'orders');
      } catch (wrapped) {
        onError?.(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    }
  );
}

export function subscribeToOrder(
  orderId: string,
  onData: (order: Order | null) => void,
  onError: (error: Error) => void
): Unsubscribe {
  const cleanId = orderId.trim();
  if (!cleanId || !/^[a-zA-Z0-9_-]{1,128}$/.test(cleanId)) {
    onData(null);
    return () => {};
  }
  const path = `orders/${cleanId}`;
  return onSnapshot(
    doc(db, 'orders', cleanId),
    (snap) => {
      if (!snap.exists()) {
        onData(null);
        return;
      }
      onData({id: snap.id, ...(snap.data() as Omit<Order, 'id'>)});
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.GET, path);
      } catch (wrapped) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    }
  );
}

export function subscribeToOrderLookup(params: {
  uid: string;
  isAdminUser: boolean;
  lookupId: string;
  onData: (order: Order | null) => void;
  onError: (error: Error) => void;
}): Unsubscribe {
  const clean = params.lookupId.trim();
  if (!clean || !/^[a-zA-Z0-9_-]{2,128}$/.test(clean)) {
    params.onData(null);
    return () => {};
  }

  // Admin direct document ID lookup works across all customer orders
  if (params.isAdminUser && !clean.toUpperCase().startsWith('ORD-')) {
    return subscribeToOrder(clean, params.onData, params.onError);
  }

  const ordersQ = params.isAdminUser
    ? query(collection(db, 'orders'), limit(100))
    : query(collection(db, 'orders'), where('userId', '==', params.uid), limit(100));

  return onSnapshot(
    ordersQ,
    (snap) => {
      const upper = clean.toUpperCase();
      const match = snap.docs.find((d) => {
        const data = d.data() as Omit<Order, 'id'>;
        return d.id === clean || (data.orderNumber && data.orderNumber.toUpperCase() === upper);
      });
      if (!match) {
        params.onData(null);
        return;
      }
      params.onData({id: match.id, ...(match.data() as Omit<Order, 'id'>)});
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, 'orders');
      } catch (wrapped) {
        params.onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    }
  );
}

export async function appendOrderEmailLogs(
  orderId: string,
  existingLogs: EmailLogEntry[] | undefined,
  newEntries: EmailLogEntry[]
): Promise<EmailLogEntry[]> {
  if (!newEntries.length) return existingLogs || [];
  const sanitized = newEntries.map((entry) => ({
    id: String(entry.id || `eml-${Date.now()}`).slice(0, 80),
    event: entry.event,
    recipientRole: entry.recipientRole,
    recipientEmail: String(entry.recipientEmail || '').slice(0, 200),
    subject: String(entry.subject || '').slice(0, 180),
    status: entry.status,
    ...(entry.error ? {error: String(entry.error).slice(0, 200)} : {}),
    timestamp: String(entry.timestamp || new Date().toISOString()).slice(0, 60),
  }));
  const merged = [...(existingLogs || []), ...sanitized].slice(-30);
  try {
    await updateDoc(doc(db, 'orders', orderId), {
      emailLogs: merged,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    console.warn('[SHIKDER EMAIL] Unable to persist emailLogs on order:', err);
  }
  return merged;
}

export async function cancelCustomerOrder(order: Order, reason?: string): Promise<Order> {
  const safeReason = (reason || 'Cancelled by customer prior to dispatch').trim().slice(0, 300);
  try {
    const nextTimeline = [
      ...(order.timeline || []),
      {
        status: 'Cancelled',
        note: safeReason,
        timestamp: new Date().toISOString(),
        actor: 'Customer',
      },
    ].slice(-30);
    await updateDoc(doc(db, 'orders', order.id), {
      orderStatus: 'Cancelled',
      statusReason: safeReason,
      timeline: nextTimeline,
      updatedAt: serverTimestamp(),
    });
    return {
      ...order,
      orderStatus: 'Cancelled',
      statusReason: safeReason,
      timeline: nextTimeline,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `orders/${order.id}`);
  }
}

export async function requestCustomerReturn(order: Order, reason: string): Promise<Order> {
  try {
    const batch = writeBatch(db);
    const returnId = `ret-${order.id}`;
    const safeReason = reason.trim().slice(0, 500);
    const shortReason = safeReason.slice(0, 300);
    const nextTimeline = [
      ...(order.timeline || []),
      {
        status: 'Return Requested',
        note: safeReason,
        timestamp: new Date().toISOString(),
        actor: 'Customer',
      },
    ].slice(-30);
    batch.set(doc(db, 'returns', returnId), {
      orderId: order.id,
      orderNumber: order.orderNumber.slice(0, 40),
      userId: order.userId,
      reason: safeReason,
      status: 'requested',
      createdAt: serverTimestamp(),
    });
    batch.update(doc(db, 'orders', order.id), {
      orderStatus: 'Return Requested',
      statusReason: shortReason,
      timeline: nextTimeline,
      updatedAt: serverTimestamp(),
    });
    await batch.commit();
    return {
      ...order,
      orderStatus: 'Return Requested',
      statusReason: shortReason,
      timeline: nextTimeline,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `returns/ret-${order.id}`);
  }
}

export async function fetchProductReviews(productId: string, uid?: string): Promise<Review[]> {
  try {
    const approvedQ = query(
      collection(db, 'reviews'),
      where('productId', '==', productId),
      where('isApproved', '==', true)
    );
    const approvedSnap = await getDocs(approvedQ);
    const reviews = approvedSnap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<Review, 'id'>)}));

    if (uid) {
      const ownQ = query(collection(db, 'reviews'), where('userId', '==', uid));
      const ownSnap = await getDocs(ownQ);
      ownSnap.docs.forEach((d) => {
        const data = d.data() as Omit<Review, 'id'>;
        if (data.productId === productId && !reviews.some((r) => r.id === d.id)) {
          reviews.push({id: d.id, ...data});
        }
      });
    }
    return sortByCreatedAtDesc(reviews);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'reviews');
  }
}

export function subscribeToProductReviews(
  productId: string,
  uid: string | undefined,
  onData: (reviews: Review[]) => void,
  onError: (error: Error) => void
): Unsubscribe {
  const cleanProductId = productId.trim();
  if (!cleanProductId || !/^[a-zA-Z0-9_-]{1,128}$/.test(cleanProductId)) {
    onData([]);
    return () => {};
  }

  let approvedMap = new Map<string, Review>();
  let ownMap = new Map<string, Review>();
  let approvedLoaded = false;
  let ownLoaded = !uid;

  const emitMerged = () => {
    if (!approvedLoaded || !ownLoaded) return;
    const merged = new Map<string, Review>();
    approvedMap.forEach((rev, id) => merged.set(id, rev));
    ownMap.forEach((rev, id) => merged.set(id, rev));
    onData(sortByCreatedAtDesc(Array.from(merged.values())));
  };

  const approvedQ = query(
    collection(db, 'reviews'),
    where('productId', '==', cleanProductId),
    where('isApproved', '==', true)
  );
  const unsubApproved = onSnapshot(
    approvedQ,
    (snap) => {
      const next = new Map<string, Review>();
      snap.docs.forEach((d) => {
        next.set(d.id, {id: d.id, ...(d.data() as Omit<Review, 'id'>)});
      });
      approvedMap = next;
      approvedLoaded = true;
      emitMerged();
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, 'reviews');
      } catch (wrapped) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    }
  );

  let unsubOwn: Unsubscribe = () => {};
  if (uid) {
    const ownQ = query(collection(db, 'reviews'), where('userId', '==', uid));
    unsubOwn = onSnapshot(
      ownQ,
      (snap) => {
        const next = new Map<string, Review>();
        snap.docs.forEach((d) => {
          const data = d.data() as Omit<Review, 'id'>;
          if (data.productId === cleanProductId) {
            next.set(d.id, {id: d.id, ...data});
          }
        });
        ownMap = next;
        ownLoaded = true;
        emitMerged();
      },
      (error) => {
        try {
          handleFirestoreError(error, OperationType.LIST, 'reviews');
        } catch (wrapped) {
          onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
        }
      }
    );
  }

  return () => {
    unsubApproved();
    unsubOwn();
  };
}

export async function submitProductReview(
  productId: string,
  user: User,
  rating: number,
  comment: string,
  isAdminUser: boolean
): Promise<string> {
  const reviewId = `rev-${Date.now()}-${user.uid.slice(0, 6)}`;
  const safeRating = Math.min(5, Math.max(1, Math.round(rating)));
  const safeComment = comment.trim().slice(0, 1000);
  const safeUserName =
    (user.displayName || user.email?.split('@')[0] || 'Verified Shopper').trim().slice(0, 100) ||
    'Verified Shopper';
  try {
    await setDoc(doc(db, 'reviews', reviewId), {
      productId,
      userId: user.uid,
      userName: safeUserName,
      rating: safeRating,
      comment: safeComment,
      isApproved: isAdminUser,
      createdAt: serverTimestamp(),
    });
    return reviewId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `reviews/${reviewId}`);
  }
}

export async function updateCustomerReview(
  reviewId: string,
  user: User,
  rating: number,
  comment: string,
  isAdminUser: boolean
): Promise<void> {
  const safeRating = Math.min(5, Math.max(1, Math.round(rating)));
  const safeComment = comment.trim().slice(0, 1000);
  const safeUserName =
    (user.displayName || user.email?.split('@')[0] || 'Verified Shopper').trim().slice(0, 100) ||
    'Verified Shopper';
  try {
    await updateDoc(doc(db, 'reviews', reviewId), {
      rating: safeRating,
      comment: safeComment,
      userName: safeUserName,
      isApproved: isAdminUser,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `reviews/${reviewId}`);
  }
}

export async function deleteProductReview(reviewId: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'reviews', reviewId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `reviews/${reviewId}`);
  }
}

export async function fetchUserNotifications(uid: string): Promise<NotificationItem[]> {
  try {
    const q = query(collection(db, 'notifications'), where('userId', '==', uid), limit(100));
    const snap = await getDocs(q);
    return sortByCreatedAtDesc(
      snap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<NotificationItem, 'id'>)}))
    ).slice(0, 40);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'notifications');
  }
}

export async function markNotificationRead(id: string) {
  try {
    await updateDoc(doc(db, 'notifications', id), {isRead: true});
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `notifications/${id}`);
  }
}

export async function subscribeToNewsletter(email: string) {
  const normalized = email.trim().toLowerCase();
  const id = normalized.replace(/[^a-z0-9]/g, '_').slice(0, 100);
  try {
    await setDoc(doc(db, 'newsletter_subscribers', id), {
      email: normalized,
      isActive: true,
      subscribedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `newsletter_subscribers/${id}`);
  }
}

// =========================================================================
// ADMIN DASHBOARD OPERATIONS
// =========================================================================
async function logAdminAction(user: User, action: string, targetCollection: string, targetId: string, summary: string) {
  const logId = `log-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  await setDoc(doc(db, 'admin_logs', logId), {
    adminUid: user.uid,
    adminEmail: user.email || '',
    action,
    targetCollection,
    targetId,
    summary,
    createdAt: serverTimestamp(),
  });
}

export async function fetchAdminWorkspaceData() {
  try {
    const [ordersSnap, usersSnap, couponsSnap, reviewsSnap, returnsSnap, refundsSnap, logsSnap, notifSnap] = await Promise.all([
      getDocs(query(collection(db, 'orders'), limit(100))),
      getDocs(query(collection(db, 'users'), limit(100))),
      getDocs(collection(db, 'coupons')),
      getDocs(query(collection(db, 'reviews'), limit(100))),
      getDocs(query(collection(db, 'returns'), limit(50))),
      getDocs(query(collection(db, 'refunds'), limit(50))),
      getDocs(query(collection(db, 'admin_logs'), limit(60))),
      getDocs(query(collection(db, 'notifications'), limit(50))),
    ]);

    return {
      orders: sortByCreatedAtDesc(ordersSnap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<Order, 'id'>)}))),
      customers: usersSnap.docs.map((d) => ({...(d.data() as UserProfile), uid: d.id})),
      coupons: couponsSnap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<Coupon, 'id'>)})),
      reviews: sortByCreatedAtDesc(reviewsSnap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<Review, 'id'>)}))),
      returns: sortByCreatedAtDesc(returnsSnap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<ReturnRequest, 'id'>)}))),
      refunds: sortByCreatedAtDesc(refundsSnap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<RefundRecord, 'id'>)}))),
      logs: sortByCreatedAtDesc(logsSnap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<AdminLog, 'id'>)}))),
      notifications: sortByCreatedAtDesc(notifSnap.docs.map((d) => ({id: d.id, ...(d.data() as Omit<NotificationItem, 'id'>)}))),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'orders');
  }
}

export async function saveAdminProduct(user: User, id: string | null, data: Omit<Product, 'id' | 'createdAt' | 'updatedAt'>) {
  const productId = id || `prod-${data.slug.slice(0, 40)}-${Date.now().toString(36)}`;
  const {id: _ignoredId, createdAt: _ignoredCreated, updatedAt: _ignoredUpdated, ...rawCleanData} = data as Product;
  const cleanData = {
    ...rawCleanData,
    images: (rawCleanData.images || [])
      .map((img) => sanitizeAppOrHttpUrl(img, ''))
      .filter(Boolean)
      .slice(0, 12),
    videoUrl: sanitizeHttpUrl(rawCleanData.videoUrl, ''),
  };
  try {
    const prodRef = doc(db, 'products', productId);
    const existingSnap = id ? await getDoc(prodRef).catch(() => null) : null;
    if (id && existingSnap?.exists()) {
      await updateDoc(prodRef, {
        ...cleanData,
        updatedAt: serverTimestamp(),
      });
      await logAdminAction(user, 'UPDATE_PRODUCT', 'products', productId, `Updated ${cleanData.name}`);
    } else {
      await setDoc(prodRef, {
        ...cleanData,
        ratingAvg: cleanData.ratingAvg ?? 5,
        ratingCount: cleanData.ratingCount ?? 0,
        soldCount: cleanData.soldCount ?? 0,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await logAdminAction(user, 'CREATE_PRODUCT', 'products', productId, `Created ${cleanData.name}`);
    }
    return productId;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `products/${productId}`);
  }
}

export async function deleteAdminProduct(user: User, productId: string, name: string) {
  try {
    await deleteDoc(doc(db, 'products', productId));
    await logAdminAction(user, 'DELETE_PRODUCT', 'products', productId, `Deleted ${name}`);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `products/${productId}`);
  }
}

export async function saveAdminCategory(user: User, id: string | null, data: Omit<Category, 'id'>) {
  const catId = id || `cat-${data.slug.slice(0, 40)}`;
  const cleanData: Omit<Category, 'id'> = {
    ...data,
    image: sanitizeAppOrHttpUrl(data.image, ''),
  };
  try {
    await setDoc(doc(db, 'categories', catId), cleanData);
    await logAdminAction(user, id ? 'UPDATE_CATEGORY' : 'CREATE_CATEGORY', 'categories', catId, cleanData.name);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `categories/${catId}`);
  }
}

export async function deleteAdminCategory(user: User, catId: string) {
  try {
    await deleteDoc(doc(db, 'categories', catId));
    await logAdminAction(user, 'DELETE_CATEGORY', 'categories', catId, `Deleted category ${catId}`);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `categories/${catId}`);
  }
}

export async function saveAdminBrand(user: User, id: string | null, data: Omit<Brand, 'id'>) {
  const brandId = id || `brand-${data.slug.slice(0, 40)}`;
  const cleanData: Omit<Brand, 'id'> = {
    ...data,
    logo: sanitizeAppOrHttpUrl(data.logo, ''),
  };
  try {
    await setDoc(doc(db, 'brands', brandId), cleanData);
    await logAdminAction(user, id ? 'UPDATE_BRAND' : 'CREATE_BRAND', 'brands', brandId, cleanData.name);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `brands/${brandId}`);
  }
}

export async function deleteAdminBrand(user: User, brandId: string) {
  try {
    await deleteDoc(doc(db, 'brands', brandId));
    await logAdminAction(user, 'DELETE_BRAND', 'brands', brandId, `Deleted brand ${brandId}`);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `brands/${brandId}`);
  }
}

export async function updateAdminOrder(
  user: User,
  order: Order,
  updates: {
    orderStatus: OrderStatus;
    paymentStatus: PaymentStatus;
    trackingCode: string;
    courierName?: string;
    trackingUrl?: string;
    riderPhone?: string;
    statusReason?: string;
  }
): Promise<Order> {
  try {
    const cleanTracking = updates.trackingCode.trim().slice(0, 80);
    const cleanCourier = (updates.courierName ?? order.courierName ?? '').trim().slice(0, 80);
    const cleanTrackingUrl = sanitizeHttpUrl(updates.trackingUrl ?? order.trackingUrl, '').slice(0, 300);
    const cleanRiderPhone = (updates.riderPhone ?? order.riderPhone ?? '').trim().slice(0, 30);
    const cleanReason = (updates.statusReason ?? order.statusReason ?? '').trim().slice(0, 300);

    const timeline = [...(order.timeline || [])];
    if (updates.orderStatus !== order.orderStatus) {
      const noteParts = [
        cleanReason ? `Reason: ${cleanReason}` : '',
        cleanCourier ? `Courier: ${cleanCourier}` : '',
        cleanTracking ? `Tracking: ${cleanTracking}` : '',
      ].filter(Boolean);
      timeline.push({
        status: updates.orderStatus,
        note: noteParts.length ? noteParts.join(' · ') : `Updated to ${updates.orderStatus}`,
        timestamp: new Date().toISOString(),
        actor: user.email || 'Admin',
      });
    }

    await updateDoc(doc(db, 'orders', order.id), {
      orderStatus: updates.orderStatus,
      paymentStatus: updates.paymentStatus,
      trackingCode: cleanTracking,
      courierName: cleanCourier,
      trackingUrl: cleanTrackingUrl,
      riderPhone: cleanRiderPhone,
      statusReason: cleanReason,
      timeline: timeline.slice(-30),
      updatedAt: serverTimestamp(),
    });
    await setDoc(doc(db, 'notifications', `ord-upd-${order.id}-${Date.now()}`), {
      userId: order.userId,
      targetRole: 'customer',
      title: `Order ${order.orderNumber}: ${updates.orderStatus}`.slice(0, 140),
      body: (cleanTracking
        ? `${cleanCourier ? `${cleanCourier} · ` : ''}Tracking reference ${cleanTracking} added.`
        : `Your order status is now ${updates.orderStatus}.`).slice(0, 500),
      type: 'order_update',
      isRead: false,
      link: `/orders/${order.id}`.slice(0, 200),
      createdAt: serverTimestamp(),
    });
    await logAdminAction(
      user,
      'UPDATE_ORDER',
      'orders',
      order.id,
      `${order.orderNumber} -> ${updates.orderStatus} (${updates.paymentStatus})`
    );

    return {
      ...order,
      orderStatus: updates.orderStatus,
      paymentStatus: updates.paymentStatus,
      trackingCode: cleanTracking,
      courierName: cleanCourier,
      trackingUrl: cleanTrackingUrl,
      riderPhone: cleanRiderPhone,
      statusReason: cleanReason,
      timeline: timeline.slice(-30),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `orders/${order.id}`);
  }
}

export async function saveAdminCoupon(user: User, coupon: Omit<Coupon, 'id'>) {
  const {id: _ignoredId, ...cleanCoupon} = coupon as Coupon;
  const code = cleanCoupon.code.trim().toUpperCase();
  try {
    await setDoc(doc(db, 'coupons', code), {
      ...cleanCoupon,
      code,
      usedCount: typeof cleanCoupon.usedCount === 'number' ? cleanCoupon.usedCount : 0,
    });
    await logAdminAction(user, 'SAVE_COUPON', 'coupons', code, `Coupon ${code} (${cleanCoupon.type}: ${cleanCoupon.value})`);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `coupons/${code}`);
  }
}

export async function deleteAdminCoupon(user: User, code: string) {
  try {
    await deleteDoc(doc(db, 'coupons', code));
    await logAdminAction(user, 'DELETE_COUPON', 'coupons', code, `Deleted coupon ${code}`);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `coupons/${code}`);
  }
}

export async function saveAdminBanner(user: User, id: string | null, banner: Omit<Banner, 'id'>) {
  const bannerId = id || `banner-${Date.now().toString(36)}`;
  const cleanBanner: Omit<Banner, 'id'> = {
    ...banner,
    imageUrl: sanitizeAppOrHttpUrl(banner.imageUrl, '/assets/catalog/hero_flagship.jpg'),
    linkUrl: sanitizeAppOrHttpUrl(banner.linkUrl, '/products'),
  };
  try {
    await setDoc(doc(db, 'banners', bannerId), cleanBanner);
    await logAdminAction(user, id ? 'UPDATE_BANNER' : 'CREATE_BANNER', 'banners', bannerId, cleanBanner.title);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `banners/${bannerId}`);
  }
}

export async function deleteAdminBanner(user: User, bannerId: string) {
  try {
    await deleteDoc(doc(db, 'banners', bannerId));
    await logAdminAction(user, 'DELETE_BANNER', 'banners', bannerId, `Deleted banner ${bannerId}`);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `banners/${bannerId}`);
  }
}

export async function moderateReviewAdmin(user: User, reviewId: string, isApproved: boolean) {
  try {
    const revRef = doc(db, 'reviews', reviewId);
    const revSnap = await getDoc(revRef).catch(() => null);
    await updateDoc(revRef, {isApproved});

    const productId = revSnap?.exists() ? String((revSnap.data() as {productId?: unknown}).productId || '') : '';
    if (productId) {
      const approvedSnap = await getDocs(
        query(collection(db, 'reviews'), where('productId', '==', productId), where('isApproved', '==', true))
      ).catch(() => null);
      if (approvedSnap) {
        const ratings = approvedSnap.docs.map((d) => Number((d.data() as {rating?: unknown}).rating || 0)).filter((r) => r >= 1 && r <= 5);
        const ratingCount = ratings.length;
        const ratingAvg = ratingCount > 0 ? Number((ratings.reduce((a, b) => a + b, 0) / ratingCount).toFixed(2)) : 0;
        await updateDoc(doc(db, 'products', productId), {
          ratingAvg,
          ratingCount,
          updatedAt: serverTimestamp(),
        }).catch(() => {});
      }
    }

    await logAdminAction(user, 'MODERATE_REVIEW', 'reviews', reviewId, isApproved ? 'Approved review' : 'Hidden review');
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `reviews/${reviewId}`);
  }
}

export async function processReturnAndRefundAdmin(
  user: User,
  ret: ReturnRequest,
  status: 'approved' | 'rejected' | 'completed',
  refundAmount?: number
) {
  try {
    await updateDoc(doc(db, 'returns', ret.id), {status});
    if (status === 'approved' && refundAmount && refundAmount > 0) {
      const refundId = `ref-${ret.id}`;
      await setDoc(doc(db, 'refunds', refundId), {
        orderId: ret.orderId,
        returnId: ret.id,
        userId: ret.userId,
        amount: refundAmount,
        method: 'Bank / Mobile Wallet',
        status: 'processed',
        createdAt: serverTimestamp(),
      });
      await updateDoc(doc(db, 'orders', ret.orderId), {
        orderStatus: 'Refunded',
        paymentStatus: 'refunded',
        statusReason: ret.reason.slice(0, 300),
        updatedAt: serverTimestamp(),
      });
    }
    await logAdminAction(user, 'PROCESS_RETURN', 'returns', ret.id, `Return ${ret.orderNumber} -> ${status}`);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `returns/${ret.id}`);
  }
}

export async function sendAdminNotification(user: User, targetUserId: string, title: string, body: string) {
  const notifId = `adm-notif-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const safeTitle = title.trim().slice(0, 140);
  const safeBody = body.trim().slice(0, 500);
  try {
    await setDoc(doc(db, 'notifications', notifId), {
      userId: targetUserId,
      targetRole: 'customer',
      title: safeTitle,
      body: safeBody,
      type: 'promo',
      isRead: false,
      link: '/products',
      createdAt: serverTimestamp(),
    });
    await logAdminAction(user, 'SEND_NOTIFICATION', 'notifications', notifId, `${safeTitle} -> ${targetUserId}`.slice(0, 300));
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `notifications/${notifId}`);
  }
}

export async function saveAdminSetting(
  user: User,
  key: 'shipping' | 'payments' | 'website',
  data: ShippingSettings | PaymentSettings | WebsiteSettings
) {
  let cleanPayload = data;
  if (key === 'website') {
    const web = data as WebsiteSettings;
    cleanPayload = {
      ...web,
      supportEmail: web.supportEmail.replace(/[\r\n\s<>]/g, '').slice(0, 200),
      instagramUrl: getInstagramUrl(web.instagramUrl),
    };
  }
  try {
    await setDoc(doc(db, 'settings', key), {
      key,
      data: cleanPayload,
      updatedAt: serverTimestamp(),
    });
    await logAdminAction(user, 'UPDATE_SETTINGS', 'settings', key, `Updated ${key} configuration`);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `settings/${key}`);
  }
}

export type GalleryUploadFolder = 'products/uploads' | 'banners' | 'categories' | 'brands' | `avatars/${string}`;

function isAllowedGalleryFolder(folder: string): boolean {
  if (folder === 'products/uploads' || folder === 'banners' || folder === 'categories' || folder === 'brands') {
    return true;
  }
  return /^avatars\/[a-zA-Z0-9_-]{1,128}$/.test(folder);
}

export function detectImageMimeTypeFromMagicBytes(bytes: Uint8Array): 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif' | null {
  if (bytes.length < 12) return null;
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  // WebP: RIFF....WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  // GIF: GIF87a / GIF89a
  if (
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return 'image/gif';
  }
  return null;
}

async function optimizeGalleryImageForUpload(file: File, maxDimension = 1600): Promise<{blob: Blob; mime: 'image/jpeg' | 'image/png' | 'image/webp'; ext: string}> {
  if (file.size === 0 || file.size > 20 * 1024 * 1024) {
    throw new Error('Selected gallery photo must be non-empty and under 20MB.');
  }

  const headerBytes = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  const detectedMime = detectImageMimeTypeFromMagicBytes(headerBytes);
  const declaredType = (file.type || '').toLowerCase();
  const isImageHint = declaredType.startsWith('image/') && declaredType !== 'image/svg+xml';

  if (!detectedMime && !isImageHint) {
    throw new Error('Invalid photo file. Please choose a photo from your device gallery.');
  }

  // Decode & re-encode via Canvas in browser to strip EXIF metadata & compress mobile camera photos cleanly
  if (typeof document !== 'undefined') {
    try {
      const objectUrl = URL.createObjectURL(file);
      try {
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
          const el = new Image();
          el.onload = () => resolve(el);
          el.onerror = () => reject(new Error('Unsupported or corrupted photo format.'));
          el.src = objectUrl;
        });

        const srcWidth = img.naturalWidth || img.width;
        const srcHeight = img.naturalHeight || img.height;
        if (srcWidth < 1 || srcHeight < 1) {
          throw new Error('Selected file does not contain valid image dimensions.');
        }

        const scale = Math.min(1, maxDimension / Math.max(srcWidth, srcHeight));
        const targetWidth = Math.max(1, Math.round(srcWidth * scale));
        const targetHeight = Math.max(1, Math.round(srcHeight * scale));

        const canvas = document.createElement('canvas');
        canvas.width = targetWidth;
        canvas.height = targetHeight;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(img, 0, 0, targetWidth, targetHeight);
          const targetMime: 'image/webp' | 'image/jpeg' =
            detectedMime === 'image/png' ? 'image/webp' : 'image/webp';
          const encoded = await new Promise<Blob | null>((resolve) =>
            canvas.toBlob((b) => resolve(b), targetMime, 0.86)
          );
          if (encoded && encoded.size > 0 && encoded.size < 5 * 1024 * 1024) {
            return {blob: encoded, mime: 'image/webp', ext: 'webp'};
          }
          const fallbackJpeg = await new Promise<Blob | null>((resolve) =>
            canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.84)
          );
          if (fallbackJpeg && fallbackJpeg.size > 0 && fallbackJpeg.size < 5 * 1024 * 1024) {
            return {blob: fallbackJpeg, mime: 'image/jpeg', ext: 'jpg'};
          }
        }
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    } catch (decodeErr) {
      if (!detectedMime) {
        throw decodeErr instanceof Error ? decodeErr : new Error('Unable to read selected photo.');
      }
    }
  }

  if (detectedMime === 'image/jpeg' || detectedMime === 'image/png' || detectedMime === 'image/webp') {
    if (file.size >= 5 * 1024 * 1024) {
      throw new Error('Image must be smaller than 5MB.');
    }
    const ext = detectedMime === 'image/png' ? 'png' : detectedMime === 'image/webp' ? 'webp' : 'jpg';
    return {blob: file, mime: detectedMime, ext};
  }

  throw new Error('Only JPEG, PNG, and WebP gallery photos are supported.');
}

export async function uploadGalleryImage(file: File, folder: GalleryUploadFolder = 'products/uploads'): Promise<string> {
  if (!isAllowedGalleryFolder(folder)) {
    throw new Error('Invalid storage destination.');
  }
  const processed = await optimizeGalleryImageForUpload(file);
  const rawBase = file.name.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48) || 'photo';
  const fileName = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}-${rawBase}.${processed.ext}`;
  const storageRef = ref(storage, `${folder}/${fileName}`);
  const snap = await uploadBytes(storageRef, processed.blob, {contentType: processed.mime});
  return getDownloadURL(snap.ref);
}

export const uploadProductImage = uploadGalleryImage;

