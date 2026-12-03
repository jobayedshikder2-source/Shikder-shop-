import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {
  BD_DIVISIONS,
  BD_PHONE_REGEX,
  formatBDT,
  getInstagramUrl,
  getWhatsAppUrl,
  normalizeBdPhone,
} from '../src/lib/bd-locations.ts';
import {DEFAULT_WEBSITE_SETTINGS} from '../src/data/seedCatalog.ts';
import {checkoutSchema, couponSchema, productSchema, reviewSchema} from '../src/lib/validators.ts';
import {DIRTY_DOZEN_TESTS} from '../firestore.rules.test.ts';

test('Bangladesh phone regex & normalization handle local and international formats', () => {
  assert.equal(BD_PHONE_REGEX.test('01712345678'), true);
  assert.equal(BD_PHONE_REGEX.test('+8801912345678'), true);
  assert.equal(BD_PHONE_REGEX.test('8801812345678'), true);
  assert.equal(BD_PHONE_REGEX.test('01212345678'), false); // invalid prefix 012
  assert.equal(BD_PHONE_REGEX.test('017123456'), false); // too short
  assert.equal(normalizeBdPhone('017 1234-5678'), '+8801712345678');
  assert.equal(normalizeBdPhone('+8801812345678'), '+8801812345678');
});

test('WhatsApp, Instagram helpers and default store details match updated contact config', () => {
  assert.equal(getWhatsAppUrl('01996266204'), 'https://wa.me/8801996266204');
  assert.equal(getWhatsAppUrl('+880 1996-266204'), 'https://wa.me/8801996266204');
  assert.equal(getInstagramUrl('@shikdershop'), 'https://www.instagram.com/shikdershop/');
  assert.equal(
    getInstagramUrl('https://www.instagram.com/shikdershop_bd/'),
    'https://www.instagram.com/shikdershop_bd/'
  );
  assert.equal(DEFAULT_WEBSITE_SETTINGS.whatsappNumber, '01996266204');
  assert.match(DEFAULT_WEBSITE_SETTINGS.address, /Asuliya/i);
});

test('Bangladesh divisions cover all 8 administrative divisions and 64 districts', () => {
  assert.equal(BD_DIVISIONS.length, 8);
  const totalDistricts = BD_DIVISIONS.reduce((sum, div) => sum + div.districts.length, 0);
  assert.equal(totalDistricts, 64);
});

test('BDT currency formatter rounds and formats with Taka symbol', () => {
  assert.equal(formatBDT(3490), '৳3,490');
  assert.equal(formatBDT(1499.6), '৳1,500');
});

test('Checkout Zod schema enforces Bangladesh shipping address and valid payment method', () => {
  const valid = checkoutSchema.safeParse({
    fullName: 'Tanvir Rahman',
    phone: '01712345678',
    email: 'tanvir@example.com',
    division: 'Dhaka',
    district: 'Dhaka',
    upazila: 'Banani',
    area: 'Road 11',
    fullAddress: 'House 14, Block F, Banani',
    paymentMethod: 'cod',
  });
  assert.equal(valid.success, true);

  const invalidPhone = checkoutSchema.safeParse({
    fullName: 'Tanvir Rahman',
    phone: '12345',
    email: 'tanvir@example.com',
    division: 'Dhaka',
    district: 'Dhaka',
    upazila: 'Banani',
    area: 'Road 11',
    fullAddress: 'House 14, Block F, Banani',
    paymentMethod: 'cod',
  });
  assert.equal(invalidPhone.success, false);

  for (const removedMethod of ['bkash', 'nagad', 'sslcommerz']) {
    const res = checkoutSchema.safeParse({
      fullName: 'Tanvir Rahman',
      phone: '01712345678',
      email: 'tanvir@example.com',
      division: 'Dhaka',
      district: 'Dhaka',
      upazila: 'Banani',
      area: 'Road 11',
      fullAddress: 'House 14, Block F, Banani',
      paymentMethod: removedMethod,
    });
    assert.equal(res.success, false);
  }
});

test('Product, Coupon, and Review validators reject malformed inputs', () => {
  assert.equal(
    reviewSchema.safeParse({rating: 6, comment: 'Great'}).success,
    false
  );
  assert.equal(
    couponSchema.safeParse({
      code: 'shikder250',
      type: 'fixed',
      value: 250,
      minPurchase: 2000,
      isActive: true,
    }).success,
    true
  );
  assert.equal(
    productSchema.safeParse({
      name: 'Test Item',
      slug: 'INVALID SLUG!',
      sku: 'SKU-1',
      categoryId: 'cat-audio',
      brandId: 'brand-shikder',
      regularPrice: 1000,
      stockQuantity: 10,
      isFeatured: false,
      isTrending: false,
      isFlashSale: false,
      isActive: true,
    }).success,
    false
  );
});

test('Security rules and Dirty Dozen adversarial test suite are present and intact', () => {
  const rulesText = fs.readFileSync(new URL('../firestore.rules', import.meta.url), 'utf-8');
  assert.match(rulesText, /allow delete:\s*if false;/);
  assert.match(rulesText, /request\.auth\.token\.email_verified == true/);
  assert.match(rulesText, /orderId == incoming\(\)\.idempotencyKey/);
  assert.match(rulesText, /resource == null \|\| existing\(\)\.userId == request\.auth\.uid/);
  assert.ok(DIRTY_DOZEN_TESTS.length >= 12);
});

test('Firestore service avoids unindexed where+orderBy queries and aggregates multi-variant stock', () => {
  const serviceText = fs.readFileSync(new URL('../src/services/firestoreService.ts', import.meta.url), 'utf-8');
  assert.equal(/where\([^)]+\)\s*,\s*orderBy\(/.test(serviceText), false);
  assert.equal(/where\([^)]+\)\s*,\s*where\([^)]+\)\s*,\s*orderBy\(/.test(serviceText), false);
  assert.match(serviceText, /totalQtyByProduct/);
  assert.match(serviceText, /sortByCreatedAtDesc/);
});

test('Authentication uses Google popup sign-in, browserLocalPersistence, onAuthStateChanged, and Email/Password login without redirect storage errors', () => {
  const firebaseText = fs.readFileSync(new URL('../src/lib/firebase.ts', import.meta.url), 'utf-8');
  const contextText = fs.readFileSync(new URL('../src/context/StoreContext.tsx', import.meta.url), 'utf-8');
  const authPageText = fs.readFileSync(new URL('../src/pages/AuthPages.tsx', import.meta.url), 'utf-8');
  const vercelConfig = fs.readFileSync(new URL('../vercel.json', import.meta.url), 'utf-8');

  assert.match(firebaseText, /getApps\(\)\.length \? getApp\(\) : initializeApp/);
  assert.match(firebaseText, /browserLocalPersistence/);
  assert.match(firebaseText, /formatFirebaseAuthError/);
  assert.match(contextText, /onAuthStateChanged/);
  assert.equal(/blocked cross-site redirect storage/i.test(contextText), false);
  assert.equal(/signInWithRedirect/.test(authPageText), false);
  assert.match(authPageText, /signInWithPopup/);
  assert.match(authPageText, /signInWithEmailAndPassword/);
  assert.match(authPageText, /createUserWithEmailAndPassword/);
  assert.equal(/signInWithPhoneNumber/.test(authPageText), false);
  assert.equal(/RecaptchaVerifier/.test(authPageText), false);
  assert.match(vercelConfig, /\/index\.html/);
});

test('OrderDetailPage renders visual OrderProgressTracker with Pending, Shipped, and Delivered stages', () => {
  const detailPageText = fs.readFileSync(new URL('../src/pages/OrderDetailPage.tsx', import.meta.url), 'utf-8');
  const progressText = fs.readFileSync(new URL('../src/components/OrderProgressTracker.tsx', import.meta.url), 'utf-8');

  assert.match(detailPageText, /<OrderProgressTracker/);
  assert.match(progressText, /'Pending'/);
  assert.match(progressText, /'Shipped'/);
  assert.match(progressText, /'Delivered'/);
  assert.match(progressText, /role="progressbar"/);
});

test('Real-time order status notification toast listens to user orders and announces status transitions', () => {
  const serviceText = fs.readFileSync(new URL('../src/services/firestoreService.ts', import.meta.url), 'utf-8');
  const contextText = fs.readFileSync(new URL('../src/context/StoreContext.tsx', import.meta.url), 'utf-8');
  const toastText = fs.readFileSync(new URL('../src/components/OrderStatusToast.tsx', import.meta.url), 'utf-8');
  const layoutText = fs.readFileSync(new URL('../src/components/Layout.tsx', import.meta.url), 'utf-8');

  assert.match(serviceText, /subscribeToUserOrders/);
  assert.match(contextText, /subscribeToUserOrders/);
  assert.match(contextText, /prevStatus && prevStatus !== o\.orderStatus/);
  assert.match(contextText, /orderStatusToasts/);
  assert.match(toastText, /previousStatus/);
  assert.match(toastText, /newStatus/);
  assert.match(toastText, /\/orders\/\$\{toast\.orderId\}/);
  assert.match(layoutText, /<OrderStatusToast \/>/);
});

test('Floating Gemini chat widget routes through server-side /api/chat using gemini-4-hydrogen without browser API key exposure', () => {
  const serverText = fs.readFileSync(new URL('../server.ts', import.meta.url), 'utf-8');
  const widgetText = fs.readFileSync(new URL('../src/components/SupportChatWidget.tsx', import.meta.url), 'utf-8');
  const layoutText = fs.readFileSync(new URL('../src/components/Layout.tsx', import.meta.url), 'utf-8');

  assert.match(serverText, /@google\/genai/);
  assert.match(serverText, /gemini-4-hydrogen/);
  assert.match(serverText, /aistudio-build/);
  assert.match(serverText, /\/api\/chat/);
  assert.equal(/@google\/genai/.test(widgetText), false);
  assert.match(widgetText, /\/api\/chat/);
  assert.match(widgetText, /subscribeToUserOrders/);
  assert.match(layoutText, /<SupportChatWidget \/>/);
});

test('Admin settings allow editing WhatsApp, Gmail, Address, Instagram and ProductCard shows average rating', () => {
  const adminText = fs.readFileSync(new URL('../src/pages/AdminDashboardPage.tsx', import.meta.url), 'utf-8');
  const cardText = fs.readFileSync(new URL('../src/components/ProductCard.tsx', import.meta.url), 'utf-8');
  const privacyText = fs.readFileSync(new URL('../src/pages/InfoPages.tsx', import.meta.url), 'utf-8');

  assert.match(adminText, /whatsappNumber/);
  assert.match(adminText, /supportEmail/);
  assert.match(adminText, /instagramUrl/);
  assert.match(adminText, /webDraft\.address/);
  assert.match(cardText, /ratingAvg/);
  assert.match(cardText, /ratingCount/);
  assert.match(privacyText, /PrivacyPolicyPage/);
});

test('ProductReviews component supports interactive star ratings, real-time Firestore sync, and author edit/delete', () => {
  const componentText = fs.readFileSync(new URL('../src/components/ProductReviews.tsx', import.meta.url), 'utf-8');
  const detailsText = fs.readFileSync(new URL('../src/pages/ProductDetailsPage.tsx', import.meta.url), 'utf-8');
  const serviceText = fs.readFileSync(new URL('../src/services/firestoreService.ts', import.meta.url), 'utf-8');
  const rulesText = fs.readFileSync(new URL('../firestore.rules', import.meta.url), 'utf-8');

  assert.match(componentText, /subscribeToProductReviews/);
  assert.match(componentText, /submitProductReview/);
  assert.match(componentText, /updateCustomerReview/);
  assert.match(componentText, /deleteProductReview/);
  assert.match(componentText, /role="radiogroup"/);
  assert.match(detailsText, /<ProductReviews/);
  assert.match(serviceText, /onSnapshot/);
  assert.match(rulesText, /hasOnly\(\['rating', 'comment', 'userName', 'isApproved'\]\)/);
});

test('Google login enforces browserLocalPersistence, popup login, profile persistence in users/{uid}, and post-save redirect', () => {
  const firebaseText = fs.readFileSync(new URL('../src/lib/firebase.ts', import.meta.url), 'utf-8');
  const authPageText = fs.readFileSync(new URL('../src/pages/AuthPages.tsx', import.meta.url), 'utf-8');
  const contextText = fs.readFileSync(new URL('../src/context/StoreContext.tsx', import.meta.url), 'utf-8');
  const serviceText = fs.readFileSync(new URL('../src/services/firestoreService.ts', import.meta.url), 'utf-8');
  const rulesText = fs.readFileSync(new URL('../firestore.rules', import.meta.url), 'utf-8');

  assert.match(firebaseText, /ensureBrowserLocalPersistence/);
  assert.match(firebaseText, /setPersistence\(auth,\s*browserLocalPersistence\)/);
  assert.match(authPageText, /setPersistence\(auth,\s*browserLocalPersistence\)/);
  assert.match(authPageText, /signInWithPopup\(auth,\s*googleProvider/);
  assert.match(authPageText, /await syncUserProfile\(cred\.user\)/);
  assert.match(authPageText, /user && profileSynced && busyMode === null/);

  assert.match(contextText, /onAuthStateChanged/);
  assert.match(contextText, /profileSynced/);

  assert.match(serviceText, /inFlightProfileSaves/);
  assert.match(serviceText, /setDoc\(userRef,\s*createPayload,\s*\{merge:\s*true\}\)/);
  assert.match(serviceText, /setDoc\(userRef,\s*mergePayload,\s*\{merge:\s*true\}\)/);
  for (const field of ['uid:', 'displayName:', 'email:', 'photoURL:', 'provider:', 'createdAt:', 'lastLoginAt:']) {
    assert.ok(serviceText.includes(field), `Missing user profile field ${field}`);
  }
  assert.equal(/accessToken|oauthAccessToken/i.test(serviceText), false);
  assert.match(rulesText, /'displayName'.*'provider'.*'lastLoginAt'/s);
});

test('Order creation & verification separates Firestore save from verification, handles network errors cleanly, and supports Vercel serverless verify', async () => {
  const serviceText = fs.readFileSync(new URL('../src/services/firestoreService.ts', import.meta.url), 'utf-8');
  const checkoutText = fs.readFileSync(new URL('../src/pages/CheckoutPage.tsx', import.meta.url), 'utf-8');
  const serverText = fs.readFileSync(new URL('../server.ts', import.meta.url), 'utf-8');
  const vercelVerifyText = fs.readFileSync(new URL('../api/checkout/verify.ts', import.meta.url), 'utf-8');

  assert.match(serviceText, /createTransactionalOrder/);
  assert.match(serviceText, /verifySavedOrderById/);
  assert.match(serviceText, /getDocFromServer\(orderRef\)/);
  assert.match(serviceText, /kind:\s*'network_error'/);
  assert.match(serviceText, /kind:\s*'verification_error'/);
  assert.equal(/deleteDoc\(orderRef\)/.test(serviceText), false);

  for (const status of ['Order Created', 'Verification Pending', 'Verified', 'Verification Failed']) {
    assert.ok(checkoutText.includes(status), `CheckoutPage missing status ${status}`);
  }
  assert.match(checkoutText, /Retry Verification/);
  assert.match(serverText, /alreadyVerified:\s*true/);
  assert.match(vercelVerifyText, /export default async function handler/);

  // Exercise /api/checkout/verify Vercel handler directly for auth rejection, cryptographic JWT verification, cross-user replay rejection, and idempotent retry
  const crypto = await import('node:crypto');
  const {default: verifyHandler, handleCheckoutVerify} = await import('../api/checkout/verify.ts');
  const {Readable} = await import('node:stream');

  const {privateKey, publicKey} = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: {type: 'spki', format: 'pem'},
    privateKeyEncoding: {type: 'pkcs8', format: 'pem'},
  });

  const signTestJwt = (payloadOverrides: Record<string, unknown> = {}) => {
    const now = Math.floor(Date.now() / 1000);
    const header = Buffer.from(JSON.stringify({alg: 'RS256', kid: 'test-kid-1', typ: 'JWT'})).toString('base64url');
    const payload = Buffer.from(
      JSON.stringify({
        aud: 'test-shikder-project',
        iss: 'https://securetoken.google.com/test-shikder-project',
        sub: 'uid_customer_1',
        iat: now - 10,
        auth_time: now - 10,
        exp: now + 3600,
        email: 'customer1@example.com',
        email_verified: true,
        ...payloadOverrides,
      })
    ).toString('base64url');
    const signer = crypto.createSign('RSA-SHA256');
    signer.update(`${header}.${payload}`);
    signer.end();
    const signature = signer.sign(privateKey).toString('base64url');
    return `${header}.${payload}.${signature}`;
  };

  const invoke = async (
    headers: Record<string, string>,
    payload: unknown,
    useTestCerts = true
  ) => {
    const req = Readable.from([Buffer.from(JSON.stringify(payload))]) as unknown as Parameters<typeof verifyHandler>[0];
    req.method = 'POST';
    req.headers = headers;
    let statusCode = 200;
    let rawBody = '';
    const res = {
      setHeader() {},
      set statusCode(code: number) {
        statusCode = code;
      },
      get statusCode() {
        return statusCode;
      },
      end(chunk?: string) {
        rawBody = chunk || '';
      },
    } as unknown as Parameters<typeof verifyHandler>[1];

    if (useTestCerts) {
      await handleCheckoutVerify(req, res, {
        projectId: 'test-shikder-project',
        fetchCertificates: async () => ({'test-kid-1': publicKey}),
      });
    } else {
      await verifyHandler(req, res);
    }
    return {statusCode, body: JSON.parse(rawBody)};
  };

  const unauth = await invoke({}, {}, false);
  assert.equal(unauth.statusCode, 401);
  assert.equal(unauth.body.verified, false);

  const samplePayload = {
    orderId: 'ord_test_12345678',
    orderNumber: 'ORD-2026-123456',
    idempotencyKey: 'ord_test_12345678',
    totalAmount: 1570,
    customerInfo: {
      fullName: 'Tanvir Rahman',
      phone: '01712345678',
      email: 'tanvir@example.com',
      division: 'Dhaka',
      district: 'Dhaka',
      upazila: 'Banani',
      area: 'Road 11',
      fullAddress: 'House 14, Block F, Banani',
    },
    items: [{productId: 'prod-1', quantity: 1}],
    paymentMethod: 'cod',
  };

  // Arbitrary dummy bearer strings must fail cryptographic signature validation
  const dummyBearer = await invoke({authorization: 'Bearer sample-firebase-id-token-12345'}, samplePayload);
  assert.equal(dummyBearer.statusCode, 401);
  assert.equal(dummyBearer.body.verified, false);

  // Expired RS256 token must be rejected
  const expiredToken = signTestJwt({exp: Math.floor(Date.now() / 1000) - 120});
  const expiredRes = await invoke({authorization: `Bearer ${expiredToken}`}, samplePayload);
  assert.equal(expiredRes.statusCode, 401);
  assert.equal(expiredRes.body.verified, false);

  // Valid signed token succeeds and supports idempotent retry for the same customer uid
  const validToken = signTestJwt({sub: 'uid_customer_1'});
  const first = await invoke({authorization: `Bearer ${validToken}`}, samplePayload);
  assert.equal(first.statusCode, 200);
  assert.equal(first.body.verified, true);
  assert.equal(first.body.alreadyVerified, false);

  const retry = await invoke({authorization: `Bearer ${validToken}`}, samplePayload);
  assert.equal(retry.statusCode, 200);
  assert.equal(retry.body.verified, true);
  assert.equal(retry.body.alreadyVerified, true);

  // Another authenticated user replaying the same order idempotency key gets 403 Forbidden
  const attackerToken = signTestJwt({sub: 'uid_attacker_99'});
  const hijackAttempt = await invoke({authorization: `Bearer ${attackerToken}`}, samplePayload);
  assert.equal(hijackAttempt.statusCode, 403);
  assert.equal(hijackAttempt.body.verified, false);
});

test('Automated EmailJS notification module builds branded HTML templates, escapes XSS, and logs sent/failed/skipped deliveries', async () => {
  const {
    buildAdminEmailHtml,
    buildCustomerEmailHtml,
    escapeHtml,
    mapOrderStatusToEmailEvent,
    sendOrderEmailNotifications,
  } = await import('../src/lib/emailNotifications.ts');

  assert.equal(escapeHtml('<script>alert(1)</script>'), '&lt;script&gt;alert(1)&lt;/script&gt;');
  assert.equal(mapOrderStatusToEmailEvent('Pending'), null);
  assert.equal(mapOrderStatusToEmailEvent('Confirmed'), 'CONFIRMED_PROCESSING');
  assert.equal(mapOrderStatusToEmailEvent('Processing'), 'CONFIRMED_PROCESSING');
  assert.equal(mapOrderStatusToEmailEvent('Shipped'), 'SHIPPED_OUT_FOR_DELIVERY');
  assert.equal(mapOrderStatusToEmailEvent('Out for Delivery'), 'SHIPPED_OUT_FOR_DELIVERY');
  assert.equal(mapOrderStatusToEmailEvent('Delivered'), 'DELIVERED');
  assert.equal(mapOrderStatusToEmailEvent('Cancelled'), 'CANCELLED_RETURNED');
  assert.equal(mapOrderStatusToEmailEvent('Refunded'), 'CANCELLED_RETURNED');

  const sampleOrder = {
    id: 'ord_email_test_1',
    orderNumber: 'ORD-2026-998877',
    idempotencyKey: 'ord_email_test_1',
    userId: 'usr-1',
    customerInfo: {
      fullName: 'Nadia <Rahman>',
      phone: '+8801712345678',
      email: 'nadia@example.com',
      division: 'Dhaka',
      district: 'Dhaka',
      upazila: 'Savar',
      area: 'Asuliya',
      fullAddress: 'House 12, Asuliya',
    },
    items: [
      {
        productId: 'prod-1',
        name: 'SHIKDER ANC Headphones',
        slug: 'shikder-anc-headphones',
        image: '',
        sku: 'SHK-ANC-1',
        variantLabel: 'Matte Black · L',
        unitPrice: 2490,
        quantity: 2,
        lineTotal: 4980,
      },
    ],
    subtotal: 4980,
    discountAmount: 250,
    couponCode: 'SHIKDER250',
    deliveryCharge: 80,
    totalAmount: 4810,
    paymentMethod: 'cod' as const,
    paymentStatus: 'unpaid' as const,
    orderStatus: 'Shipped' as const,
    trackingCode: 'STD-90909',
    courierName: 'Steadfast Courier',
    trackingUrl: 'https://steadfast.com.bd/t/STD-90909',
    riderPhone: '+8801911223344',
    statusReason: 'Customer requested size swap',
    timeline: [],
  };

  const shippedHtml = buildCustomerEmailHtml({
    event: 'SHIPPED_OUT_FOR_DELIVERY',
    order: sampleOrder,
    websiteSettings: DEFAULT_WEBSITE_SETTINGS,
  });
  assert.match(shippedHtml.html, /Nadia &lt;Rahman&gt;/);
  assert.equal(shippedHtml.html.includes('<Rahman>'), false);
  assert.match(shippedHtml.html, /Steadfast Courier/);
  assert.match(shippedHtml.html, /STD-90909/);
  assert.match(shippedHtml.html, /\+8801911223344/);
  assert.match(shippedHtml.html, /৳4,810/);

  const deliveredHtml = buildCustomerEmailHtml({
    event: 'DELIVERED',
    order: {...sampleOrder, orderStatus: 'Delivered'},
    websiteSettings: DEFAULT_WEBSITE_SETTINGS,
  });
  assert.match(deliveredHtml.html, /Leave a Product Review/);

  const adminNewOrderHtml = buildAdminEmailHtml({
    event: 'NEW_ORDER',
    order: {...sampleOrder, orderStatus: 'Pending'},
    websiteSettings: DEFAULT_WEBSITE_SETTINGS,
  });
  assert.match(adminNewOrderHtml.subject, /ORD-2026-998877/);
  assert.match(adminNewOrderHtml.html, /nadia@example\.com/);

  // 1. Unconfigured EmailJS keys skip cleanly without throwing
  const skipped = await sendOrderEmailNotifications({
    event: 'NEW_ORDER',
    order: sampleOrder,
    websiteSettings: DEFAULT_WEBSITE_SETTINGS,
  });
  assert.equal(skipped.sentCount, 0);
  assert.equal(skipped.skippedCount, 2);

  // 2. Configured EmailJS dispatches via fetch for NEW_ORDER (2 recipients) and handles HTTP failures cleanly
  const originalFetch = globalThis.fetch;
  try {
    let callCount = 0;
    globalThis.fetch = (async () => {
      callCount += 1;
      if (callCount === 1) {
        return new Response('OK', {status: 200});
      }
      return new Response('Invalid template', {status: 400});
    }) as typeof fetch;

    const configuredSettings = {
      ...DEFAULT_WEBSITE_SETTINGS,
      emailNotifications: {
        enabled: true,
        publicKey: 'pub_test_123',
        serviceId: 'srv_test_123',
        customerTemplateId: 'tpl_cust_123',
        adminTemplateId: 'tpl_admin_123',
        adminEmail: 'bnagladeshbodnaparty@gmail.com',
      },
    };

    const batchRes = await sendOrderEmailNotifications({
      event: 'CANCELLED_RETURNED',
      order: {...sampleOrder, orderStatus: 'Cancelled'},
      websiteSettings: configuredSettings,
      reason: 'Customer requested cancellation',
    });
    assert.equal(batchRes.logs.length, 2);
    assert.equal(batchRes.sentCount, 1);
    assert.equal(batchRes.failedCount, 1);
    assert.match(batchRes.summaryMessage, /Partial email delivery/);

    const checkoutText = fs.readFileSync(new URL('../src/pages/CheckoutPage.tsx', import.meta.url), 'utf-8');
    const detailText = fs.readFileSync(new URL('../src/pages/OrderDetailPage.tsx', import.meta.url), 'utf-8');
    const adminText = fs.readFileSync(new URL('../src/pages/AdminDashboardPage.tsx', import.meta.url), 'utf-8');
    assert.match(checkoutText, /sendOrderEmailNotifications/);
    assert.match(detailText, /CANCELLED_RETURNED/);
    assert.match(adminText, /sendTestOrderEmail/);
    assert.match(adminText, /Email Activity Logs/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('URL sanitization blocks dangerous javascript:/data:/hostile URLs and local catalog uses gallery assets', async () => {
  const {sanitizeHttpUrl, sanitizeAppOrHttpUrl} = await import('../src/lib/bd-locations.ts');
  const {detectImageMimeTypeFromMagicBytes} = await import('../src/services/firestoreService.ts');

  assert.equal(sanitizeHttpUrl('javascript:alert(1)', ''), '');
  assert.equal(sanitizeHttpUrl('data:text/html,<script>alert(1)</script>', ''), '');
  assert.equal(sanitizeHttpUrl('https://steadfast.com.bd/t/123', ''), 'https://steadfast.com.bd/t/123');
  assert.equal(sanitizeAppOrHttpUrl('//evil.com/phish', '/products'), '/products');
  assert.equal(sanitizeAppOrHttpUrl('/assets/catalog/hero_flagship.jpg', '/products'), '/assets/catalog/hero_flagship.jpg');
  assert.equal(getInstagramUrl('javascript:alert(1)'), 'https://www.instagram.com/javascriptalert1/');
  assert.equal(getInstagramUrl('https://evil.com/phish'), 'https://www.instagram.com/');
  assert.equal(getWhatsAppUrl('https://evil.com/phish'), 'https://wa.me/8801996266204');

  // Magic-byte verification rejects spoofed HTML/SVG bytes and accepts JPEG/PNG/WebP signatures
  const jpegSig = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
  const pngSig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
  const htmlSpoof = new Uint8Array(Buffer.from('<svg onload=alert(1)>'));
  assert.equal(detectImageMimeTypeFromMagicBytes(jpegSig), 'image/jpeg');
  assert.equal(detectImageMimeTypeFromMagicBytes(pngSig), 'image/png');
  assert.equal(detectImageMimeTypeFromMagicBytes(htmlSpoof), null);

  // Seed catalog uses local /assets/catalog/ photos and zero external URLs
  const seedText = fs.readFileSync(new URL('../src/data/seedCatalog.ts', import.meta.url), 'utf-8');
  assert.equal(/lh3\.googleusercontent\.com/i.test(seedText), false);
  assert.match(seedText, /\/assets\/catalog\/hero_flagship\.jpg/);

  // GalleryPhotoPicker and AdminDashboardPage use gallery file inputs rather than external image URL fields
  const pickerText = fs.readFileSync(new URL('../src/components/GalleryPhotoPicker.tsx', import.meta.url), 'utf-8');
  const adminText = fs.readFileSync(new URL('../src/pages/AdminDashboardPage.tsx', import.meta.url), 'utf-8');
  assert.match(pickerText, /accept="image\/\*"/);
  assert.match(adminText, /<GalleryPhotoPicker/);
  assert.equal(/placeholder="https:\/\/\.\.\. product photo URL"/i.test(adminText), false);
});



