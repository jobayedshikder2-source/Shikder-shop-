/**
 * SHIKDER SHOP — Automated Client-Side Email Notification System (EmailJS REST Integration)
 * -----------------------------------------------------------------------------------------
 * Sends branded, mobile-responsive HTML emails to both Customers and the Store Admin
 * for all order lifecycle events without requiring a dedicated SMTP backend server.
 *
 * SETUP INSTRUCTIONS:
 * 1. Create a free account at https://www.emailjs.com/ and connect Gmail / Email Service.
 * 2. Create an Email Template containing:
 *      - Subject: {{subject}}
 *      - To Email: {{to_email}}
 *      - Body (Source / HTML mode): {{{html_body}}}
 *    (You can optionally create a second template for Admin alerts, or reuse the same template!)
 * 3. Paste your public keys below OR configure them live inside:
 *    Admin Dashboard -> Website Settings -> Automated Email Notifications (EmailJS).
 *    You can also define VITE_EMAILJS_* variables in your environment / Vercel dashboard.
 */

import {formatBDT} from './bd-locations';
import {BOOTSTRAPPED_ADMIN_EMAIL} from './firebase';
import type {
  EmailLogEntry,
  EmailNotificationEvent,
  EmailNotificationSettings,
  Order,
  OrderStatus,
  ShippingSettings,
  WebsiteSettings,
} from '../types/ecommerce';

// ============================================================================
// 1. CENTRAL EMAILJS CONFIGURATION OBJECT (Paste your EmailJS keys here)
// ============================================================================
export const EMAIL_NOTIFICATION_CONFIG: EmailNotificationSettings & {apiEndpoint: string} = {
  enabled: true,
  publicKey: 'YOUR_EMAILJS_PUBLIC_KEY', // e.g. 'user_abc123XYZ' or 'p8K...'
  serviceId: 'YOUR_EMAILJS_SERVICE_ID', // e.g. 'service_shikder_gmail'
  customerTemplateId: 'YOUR_EMAILJS_CUSTOMER_TEMPLATE_ID', // e.g. 'template_order_html'
  adminTemplateId: 'YOUR_EMAILJS_ADMIN_TEMPLATE_ID', // Optional: falls back to customerTemplateId if left as placeholder
  adminEmail: BOOTSTRAPPED_ADMIN_EMAIL, // Default: 'bnagladeshbodnaparty@gmail.com'
  apiEndpoint: 'https://api.emailjs.com/api/v1.0/email/send',
};

const BRAND_COLORS = {
  primary: '#006B58',
  primaryDark: '#004D40',
  accent: '#B45309',
  danger: '#B91C1C',
  dangerBg: '#FEF2F2',
  surfaceBg: '#F4F7F6',
  cardBg: '#FFFFFF',
  softBg: '#F8FAF9',
  border: '#E2E8F0',
  textMain: '#0F172A',
  textMuted: '#475569',
};

function readViteEnv(name: string): string {
  const envObj = (import.meta as unknown as {env?: Record<string, string | undefined>}).env;
  const val = envObj?.[name];
  return typeof val === 'string' ? val.trim() : '';
}

function isConfiguredValue(value: string | undefined): boolean {
  const trimmed = (value || '').trim();
  return Boolean(trimmed) && !trimmed.startsWith('YOUR_EMAILJS_');
}

function sanitizeUrl(url: string | undefined, fallback: string): string {
  const raw = (url || '').trim();
  if (!raw) return fallback;
  if (/^https?:\/\//i.test(raw)) return raw;
  return fallback;
}

function getAppBaseUrl(): string {
  if (typeof window !== 'undefined' && window.location?.origin) {
    return window.location.origin;
  }
  return 'https://shikder-shop.vercel.app';
}

/**
 * Escapes user-controlled strings before HTML interpolation to prevent injection in emails.
 */
export function escapeHtml(input: unknown): string {
  return String(input ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Resolves the effective EmailJS settings by merging:
 * Admin Firestore WebsiteSettings -> VITE_EMAILJS_* env vars -> EMAIL_NOTIFICATION_CONFIG.
 */
export function resolveEmailConfig(websiteSettings?: WebsiteSettings): EmailNotificationSettings & {apiEndpoint: string} {
  const saved = websiteSettings?.emailNotifications;

  const envPublicKey = readViteEnv('VITE_EMAILJS_PUBLIC_KEY');
  const envServiceId = readViteEnv('VITE_EMAILJS_SERVICE_ID');
  const envCustomerTpl = readViteEnv('VITE_EMAILJS_CUSTOMER_TEMPLATE_ID');
  const envAdminTpl = readViteEnv('VITE_EMAILJS_ADMIN_TEMPLATE_ID');
  const envAdminEmail = readViteEnv('VITE_SHIKDER_ADMIN_EMAIL');

  const publicKey =
    (isConfiguredValue(saved?.publicKey) && saved!.publicKey.trim()) ||
    (isConfiguredValue(envPublicKey) && envPublicKey) ||
    EMAIL_NOTIFICATION_CONFIG.publicKey;

  const serviceId =
    (isConfiguredValue(saved?.serviceId) && saved!.serviceId.trim()) ||
    (isConfiguredValue(envServiceId) && envServiceId) ||
    EMAIL_NOTIFICATION_CONFIG.serviceId;

  const customerTemplateId =
    (isConfiguredValue(saved?.customerTemplateId) && saved!.customerTemplateId.trim()) ||
    (isConfiguredValue(envCustomerTpl) && envCustomerTpl) ||
    EMAIL_NOTIFICATION_CONFIG.customerTemplateId;

  const rawAdminTemplateId =
    (isConfiguredValue(saved?.adminTemplateId) && saved!.adminTemplateId.trim()) ||
    (isConfiguredValue(envAdminTpl) && envAdminTpl) ||
    EMAIL_NOTIFICATION_CONFIG.adminTemplateId;

  const adminTemplateId = isConfiguredValue(rawAdminTemplateId) ? rawAdminTemplateId : customerTemplateId;

  const adminEmail =
    (saved?.adminEmail || '').trim() ||
    envAdminEmail ||
    (websiteSettings?.supportEmail || '').trim() ||
    EMAIL_NOTIFICATION_CONFIG.adminEmail;

  const enabled = saved?.enabled !== undefined ? Boolean(saved.enabled) : EMAIL_NOTIFICATION_CONFIG.enabled;

  return {
    enabled,
    publicKey,
    serviceId,
    customerTemplateId,
    adminTemplateId,
    adminEmail,
    apiEndpoint: EMAIL_NOTIFICATION_CONFIG.apiEndpoint,
  };
}

export function isEmailConfigReady(config: EmailNotificationSettings): boolean {
  return (
    config.enabled &&
    isConfiguredValue(config.publicKey) &&
    isConfiguredValue(config.serviceId) &&
    isConfiguredValue(config.customerTemplateId)
  );
}

/**
 * Maps an OrderStatus transition to the corresponding automated email trigger event.
 */
export function mapOrderStatusToEmailEvent(status: OrderStatus): EmailNotificationEvent | null {
  switch (status) {
    case 'Confirmed':
    case 'Processing':
    case 'Packed':
      return 'CONFIRMED_PROCESSING';
    case 'Shipped':
    case 'Out for Delivery':
      return 'SHIPPED_OUT_FOR_DELIVERY';
    case 'Delivered':
      return 'DELIVERED';
    case 'Cancelled':
    case 'Return Requested':
    case 'Returned':
    case 'Refunded':
      return 'CANCELLED_RETURNED';
    case 'Pending':
    default:
      return null;
  }
}

function getEstimatedDeliveryText(order: Order, shippingSettings?: ShippingSettings): string {
  const isDhaka =
    order.customerInfo.division.toLowerCase() === 'dhaka' &&
    order.customerInfo.district.toLowerCase() === 'dhaka';
  if (isDhaka) {
    return shippingSettings?.estimatedDhakaDays || '24–48 hours inside Dhaka';
  }
  return shippingSettings?.estimatedOutsideDays || '2–4 business days across Bangladesh';
}

function getPaymentLabel(order: Order): string {
  if (order.paymentStatus === 'paid') return 'Paid';
  if (order.paymentStatus === 'refunded') return 'Refunded';
  return 'Cash on Delivery (COD)';
}

function renderOrderItemsTableHtml(order: Order): string {
  const rows = order.items
    .map(
      (item) => `
      <tr>
        <td style="padding:10px 8px;border-bottom:1px solid ${BRAND_COLORS.border};font-size:13px;color:${BRAND_COLORS.textMain};">
          <div style="font-weight:600;">${escapeHtml(item.name)}</div>
          <div style="font-size:11px;color:${BRAND_COLORS.textMuted};margin-top:2px;">
            Variant: ${escapeHtml(item.variantLabel || 'Standard')}${item.sku ? ` · SKU: ${escapeHtml(item.sku)}` : ''}
          </div>
        </td>
        <td align="center" style="padding:10px 8px;border-bottom:1px solid ${BRAND_COLORS.border};font-size:13px;color:${BRAND_COLORS.textMain};white-space:nowrap;">
          ${escapeHtml(item.quantity)}
        </td>
        <td align="right" style="padding:10px 8px;border-bottom:1px solid ${BRAND_COLORS.border};font-size:13px;color:${BRAND_COLORS.textMuted};white-space:nowrap;">
          ${escapeHtml(formatBDT(item.unitPrice))}
        </td>
        <td align="right" style="padding:10px 8px;border-bottom:1px solid ${BRAND_COLORS.border};font-size:13px;font-weight:600;color:${BRAND_COLORS.textMain};white-space:nowrap;">
          ${escapeHtml(formatBDT(item.lineTotal))}
        </td>
      </tr>`
    )
    .join('');

  return `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%;margin-top:12px;">
      <thead>
        <tr style="background-color:${BRAND_COLORS.softBg};">
          <th align="left" style="padding:10px 8px;border-bottom:2px solid ${BRAND_COLORS.border};font-size:11px;text-transform:uppercase;letter-spacing:0.04em;color:${BRAND_COLORS.textMuted};">Item &amp; Variant</th>
          <th align="center" style="padding:10px 8px;border-bottom:2px solid ${BRAND_COLORS.border};font-size:11px;text-transform:uppercase;letter-spacing:0.04em;color:${BRAND_COLORS.textMuted};">Qty</th>
          <th align="right" style="padding:10px 8px;border-bottom:2px solid ${BRAND_COLORS.border};font-size:11px;text-transform:uppercase;letter-spacing:0.04em;color:${BRAND_COLORS.textMuted};">Price</th>
          <th align="right" style="padding:10px 8px;border-bottom:2px solid ${BRAND_COLORS.border};font-size:11px;text-transform:uppercase;letter-spacing:0.04em;color:${BRAND_COLORS.textMuted};">Subtotal</th>
        </tr>
      </thead>
      <tbody>
        ${rows}
      </tbody>
    </table>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%;margin-top:10px;">
      <tr>
        <td style="padding:4px 8px;font-size:13px;color:${BRAND_COLORS.textMuted};">Items Subtotal</td>
        <td align="right" style="padding:4px 8px;font-size:13px;color:${BRAND_COLORS.textMain};font-weight:600;">${escapeHtml(formatBDT(order.subtotal))}</td>
      </tr>
      ${
        order.discountAmount > 0
          ? `<tr>
               <td style="padding:4px 8px;font-size:13px;color:${BRAND_COLORS.primary};">Discount${order.couponCode ? ` (${escapeHtml(order.couponCode)})` : ''}</td>
               <td align="right" style="padding:4px 8px;font-size:13px;color:${BRAND_COLORS.primary};font-weight:600;">-${escapeHtml(formatBDT(order.discountAmount))}</td>
             </tr>`
          : ''
      }
      <tr>
        <td style="padding:4px 8px;font-size:13px;color:${BRAND_COLORS.textMuted};">Delivery Charge</td>
        <td align="right" style="padding:4px 8px;font-size:13px;color:${BRAND_COLORS.textMain};font-weight:600;">${order.deliveryCharge === 0 ? 'FREE' : escapeHtml(formatBDT(order.deliveryCharge))}</td>
      </tr>
      <tr>
        <td style="padding:10px 8px 4px;border-top:2px solid ${BRAND_COLORS.border};font-size:15px;font-weight:700;color:${BRAND_COLORS.textMain};">
          Total Payable (${escapeHtml(getPaymentLabel(order))})
        </td>
        <td align="right" style="padding:10px 8px 4px;border-top:2px solid ${BRAND_COLORS.border};font-size:18px;font-weight:800;color:${BRAND_COLORS.primary};">
          ${escapeHtml(formatBDT(order.totalAmount))}
        </td>
      </tr>
    </table>
  `;
}

function wrapShikderEmailShell(params: {
  brandName: string;
  headerBadge: string;
  headerTitle: string;
  headerSubtitle: string;
  accentColor?: string;
  bodyHtml: string;
  supportPhone?: string;
  supportEmail?: string;
  address?: string;
}): string {
  const accent = params.accentColor || BRAND_COLORS.primary;
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(params.headerTitle)}</title>
</head>
<body style="margin:0;padding:0;background-color:${BRAND_COLORS.surfaceBg};font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:${BRAND_COLORS.surfaceBg};padding:24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background-color:${BRAND_COLORS.cardBg};border-radius:16px;overflow:hidden;border:1px solid ${BRAND_COLORS.border};">
          <tr>
            <td style="background-color:${accent};padding:24px 28px;color:#FFFFFF;">
              <div style="font-size:11px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;opacity:0.9;">
                ${escapeHtml(params.brandName)} · ${escapeHtml(params.headerBadge)}
              </div>
              <h1 style="margin:6px 0 4px;font-size:22px;line-height:1.25;font-weight:800;color:#FFFFFF;">
                ${escapeHtml(params.headerTitle)}
              </h1>
              <p style="margin:0;font-size:13px;line-height:1.45;color:#E2F5F0;">
                ${escapeHtml(params.headerSubtitle)}
              </p>
            </td>
          </tr>
          <tr>
            <td style="padding:24px 28px;color:${BRAND_COLORS.textMain};font-size:14px;line-height:1.6;">
              ${params.bodyHtml}
            </td>
          </tr>
          <tr>
            <td style="background-color:${BRAND_COLORS.softBg};padding:18px 28px;border-top:1px solid ${BRAND_COLORS.border};font-size:12px;color:${BRAND_COLORS.textMuted};line-height:1.5;">
              <div style="font-weight:700;color:${BRAND_COLORS.textMain};margin-bottom:4px;">${escapeHtml(params.brandName)}</div>
              ${params.address ? `<div>${escapeHtml(params.address)}</div>` : ''}
              <div>
                ${params.supportPhone ? `Phone / WhatsApp: ${escapeHtml(params.supportPhone)}` : ''}
                ${params.supportPhone && params.supportEmail ? ' · ' : ''}
                ${params.supportEmail ? `Email: ${escapeHtml(params.supportEmail)}` : ''}
              </div>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export function buildCustomerEmailHtml(params: {
  event: EmailNotificationEvent;
  order: Order;
  websiteSettings?: WebsiteSettings;
  shippingSettings?: ShippingSettings;
  courierName?: string;
  trackingCode?: string;
  trackingUrl?: string;
  riderPhone?: string;
  reason?: string;
}): {subject: string; html: string} {
  const {event, order, websiteSettings, shippingSettings} = params;
  const brandName = websiteSettings?.brandName || 'SHIKDER SHOP';
  const baseUrl = getAppBaseUrl();
  const orderLink = `${baseUrl}/orders/${encodeURIComponent(order.id)}`;
  const firstProductSlug = order.items[0]?.slug ? `${baseUrl}/product/${encodeURIComponent(order.items[0].slug)}` : orderLink;
  const deliveryEstimate = getEstimatedDeliveryText(order, shippingSettings);
  const fullAddress = [
    order.customerInfo.fullAddress,
    order.customerInfo.area,
    order.customerInfo.upazila,
    order.customerInfo.district,
    order.customerInfo.division,
  ]
    .filter(Boolean)
    .join(', ');

  const trackingCode = (params.trackingCode ?? order.trackingCode ?? '').trim();
  const courierName = (params.courierName ?? order.courierName ?? '').trim();
  const trackingUrl = sanitizeUrl(params.trackingUrl ?? order.trackingUrl, '');
  const riderPhone = (params.riderPhone ?? order.riderPhone ?? '').trim();
  const reason = (params.reason ?? order.statusReason ?? '').trim();

  const itemsTableHtml = renderOrderItemsTableHtml(order);
  const addressBlock = `
    <div style="margin-top:16px;padding:14px 16px;border-radius:12px;background-color:${BRAND_COLORS.softBg};border:1px solid ${BRAND_COLORS.border};font-size:13px;">
      <div style="font-weight:700;color:${BRAND_COLORS.textMain};margin-bottom:4px;">Delivery Address</div>
      <div>${escapeHtml(order.customerInfo.fullName)} · ${escapeHtml(order.customerInfo.phone)}</div>
      <div style="color:${BRAND_COLORS.textMuted};margin-top:2px;">${escapeHtml(fullAddress)}</div>
      ${order.customerInfo.instructions ? `<div style="color:${BRAND_COLORS.textMuted};margin-top:4px;font-style:italic;">Note: ${escapeHtml(order.customerInfo.instructions)}</div>` : ''}
    </div>
  `;

  if (event === 'NEW_ORDER') {
    const subject = `[${brandName}] Order Confirmed — ${order.orderNumber} (${formatBDT(order.totalAmount)})`;
    const html = wrapShikderEmailShell({
      brandName,
      headerBadge: 'Order Confirmation',
      headerTitle: `Thank you, ${order.customerInfo.fullName}!`,
      headerSubtitle: `Your order ${order.orderNumber} has been received and saved.`,
      supportPhone: websiteSettings?.supportPhone,
      supportEmail: websiteSettings?.supportEmail,
      address: websiteSettings?.address,
      bodyHtml: `
        <p style="margin:0 0 12px;">
          We have received your order <strong>${escapeHtml(order.orderNumber)}</strong>.
          Estimated delivery: <strong>${escapeHtml(deliveryEstimate)}</strong>.
        </p>
        ${itemsTableHtml}
        ${addressBlock}
        <div style="margin-top:20px;text-align:center;">
          <a href="${escapeHtml(orderLink)}" style="display:inline-block;padding:12px 24px;background-color:${BRAND_COLORS.primary};color:#FFFFFF;text-decoration:none;border-radius:999px;font-weight:700;font-size:13px;">
            Track Order Status
          </a>
        </div>
      `,
    });
    return {subject, html};
  }

  if (event === 'CONFIRMED_PROCESSING') {
    const subject = `[${brandName}] Order ${order.orderNumber} Confirmed & Being Prepared`;
    const html = wrapShikderEmailShell({
      brandName,
      headerBadge: order.orderStatus,
      headerTitle: `Order ${order.orderNumber} is Verified & Accepted`,
      headerSubtitle: `Our fulfillment team at ${brandName} is preparing your items for dispatch.`,
      supportPhone: websiteSettings?.supportPhone,
      supportEmail: websiteSettings?.supportEmail,
      address: websiteSettings?.address,
      bodyHtml: `
        <p style="margin:0 0 12px;">
          Hello <strong>${escapeHtml(order.customerInfo.fullName)}</strong>, great news! Your order is currently
          <strong>${escapeHtml(order.orderStatus)}</strong> and is being packed for courier handover.
        </p>
        <p style="margin:0 0 12px;color:${BRAND_COLORS.textMuted};">
          Estimated arrival window: <strong>${escapeHtml(deliveryEstimate)}</strong>.
        </p>
        ${itemsTableHtml}
        ${addressBlock}
        <div style="margin-top:20px;text-align:center;">
          <a href="${escapeHtml(orderLink)}" style="display:inline-block;padding:12px 24px;background-color:${BRAND_COLORS.primary};color:#FFFFFF;text-decoration:none;border-radius:999px;font-weight:700;font-size:13px;">
            View Live Order Tracker
          </a>
        </div>
      `,
    });
    return {subject, html};
  }

  if (event === 'SHIPPED_OUT_FOR_DELIVERY') {
    const isOut = order.orderStatus === 'Out for Delivery';
    const subject = `[${brandName}] Order ${order.orderNumber} ${isOut ? 'Out for Delivery' : 'Shipped via Courier'}`;
    const courierDetailsRows = [
      courierName ? `<div><strong>Courier Service:</strong> ${escapeHtml(courierName)}</div>` : '',
      trackingCode ? `<div><strong>Tracking ID:</strong> <span style="font-family:monospace;">${escapeHtml(trackingCode)}</span></div>` : '',
      riderPhone ? `<div><strong>Rider Phone:</strong> ${escapeHtml(riderPhone)}</div>` : '',
    ]
      .filter(Boolean)
      .join('');

    const html = wrapShikderEmailShell({
      brandName,
      headerBadge: order.orderStatus,
      headerTitle: isOut ? 'Your Parcel Is Out for Delivery!' : 'Your Parcel Has Been Shipped!',
      headerSubtitle: `Order ${order.orderNumber} has been handed over to our delivery partner.`,
      accentColor: BRAND_COLORS.accent,
      supportPhone: websiteSettings?.supportPhone,
      supportEmail: websiteSettings?.supportEmail,
      address: websiteSettings?.address,
      bodyHtml: `
        <p style="margin:0 0 12px;">
          Hello <strong>${escapeHtml(order.customerInfo.fullName)}</strong>, your ${brandName} parcel is on the way!
          Total payable upon delivery: <strong>${escapeHtml(formatBDT(order.totalAmount))} (${escapeHtml(getPaymentLabel(order))})</strong>.
        </p>
        ${
          courierDetailsRows
            ? `<div style="margin:14px 0;padding:14px 16px;border-radius:12px;background-color:#FFFBEB;border:1px solid #FDE68A;font-size:13px;line-height:1.7;">
                 <div style="font-weight:700;color:${BRAND_COLORS.accent};margin-bottom:4px;">Courier &amp; Rider Details</div>
                 ${courierDetailsRows}
                 ${
                   trackingUrl
                     ? `<div style="margin-top:8px;"><a href="${escapeHtml(trackingUrl)}" style="color:${BRAND_COLORS.primary};font-weight:700;text-decoration:underline;">Open Courier Tracking Link &rarr;</a></div>`
                     : ''
                 }
               </div>`
            : ''
        }
        ${addressBlock}
        ${itemsTableHtml}
        <div style="margin-top:20px;text-align:center;">
          <a href="${escapeHtml(trackingUrl || orderLink)}" style="display:inline-block;padding:12px 24px;background-color:${BRAND_COLORS.primary};color:#FFFFFF;text-decoration:none;border-radius:999px;font-weight:700;font-size:13px;">
            ${trackingUrl ? 'Track Parcel Now' : 'View Delivery Status'}
          </a>
        </div>
      `,
    });
    return {subject, html};
  }

  if (event === 'DELIVERED') {
    const subject = `[${brandName}] Order ${order.orderNumber} Delivered — Share Your Feedback`;
    const html = wrapShikderEmailShell({
      brandName,
      headerBadge: 'Delivered',
      headerTitle: 'Your Parcel Has Been Delivered!',
      headerSubtitle: `Thank you for shopping with ${brandName}.`,
      supportPhone: websiteSettings?.supportPhone,
      supportEmail: websiteSettings?.supportEmail,
      address: websiteSettings?.address,
      bodyHtml: `
        <p style="margin:0 0 12px;">
          Hello <strong>${escapeHtml(order.customerInfo.fullName)}</strong>, your order
          <strong>${escapeHtml(order.orderNumber)}</strong> has been marked as <strong>Delivered</strong>.
        </p>
        <p style="margin:0 0 14px;color:${BRAND_COLORS.textMuted};">
          We hope you love your purchase! Taking 30 seconds to leave a star rating and honest review helps fellow shoppers across Bangladesh.
        </p>
        ${itemsTableHtml}
        <div style="margin-top:22px;text-align:center;">
          <a href="${escapeHtml(firstProductSlug)}" style="display:inline-block;padding:12px 24px;background-color:${BRAND_COLORS.primary};color:#FFFFFF;text-decoration:none;border-radius:999px;font-weight:700;font-size:13px;">
            Leave a Product Review
          </a>
        </div>
      `,
    });
    return {subject, html};
  }

  // CANCELLED_RETURNED
  const subject = `[${brandName}] Order ${order.orderNumber} Update: ${order.orderStatus}`;
  const html = wrapShikderEmailShell({
    brandName,
    headerBadge: order.orderStatus,
    headerTitle: `Order ${order.orderNumber} — ${order.orderStatus}`,
    headerSubtitle: 'Important update regarding your order status.',
    accentColor: BRAND_COLORS.danger,
    supportPhone: websiteSettings?.supportPhone,
    supportEmail: websiteSettings?.supportEmail,
    address: websiteSettings?.address,
    bodyHtml: `
      <p style="margin:0 0 12px;">
        Hello <strong>${escapeHtml(order.customerInfo.fullName)}</strong>, your order
        <strong>${escapeHtml(order.orderNumber)}</strong> is now marked as <strong>${escapeHtml(order.orderStatus)}</strong>.
      </p>
      ${
        reason
          ? `<div style="margin:12px 0;padding:14px 16px;border-radius:12px;background-color:${BRAND_COLORS.dangerBg};border:1px solid #FECACA;font-size:13px;">
               <strong style="color:${BRAND_COLORS.danger};">Reason / Note:</strong> ${escapeHtml(reason)}
             </div>`
          : ''
      }
      ${itemsTableHtml}
      <div style="margin-top:20px;text-align:center;">
        <a href="${escapeHtml(orderLink)}" style="display:inline-block;padding:12px 24px;background-color:${BRAND_COLORS.textMain};color:#FFFFFF;text-decoration:none;border-radius:999px;font-weight:700;font-size:13px;">
          View Order Summary
        </a>
      </div>
    `,
  });
  return {subject, html};
}

export function buildAdminEmailHtml(params: {
  event: 'NEW_ORDER' | 'CANCELLED_RETURNED';
  order: Order;
  websiteSettings?: WebsiteSettings;
  reason?: string;
}): {subject: string; html: string} {
  const {event, order, websiteSettings} = params;
  const brandName = websiteSettings?.brandName || 'SHIKDER SHOP';
  const adminOrdersLink = `${getAppBaseUrl()}/admin`;
  const reason = (params.reason ?? order.statusReason ?? '').trim();
  const fullAddress = [
    order.customerInfo.fullAddress,
    order.customerInfo.area,
    order.customerInfo.upazila,
    order.customerInfo.district,
    order.customerInfo.division,
  ]
    .filter(Boolean)
    .join(', ');

  const isCancel = event === 'CANCELLED_RETURNED';
  const subject = isCancel
    ? `[ADMIN ALERT] ${order.orderStatus}: ${order.orderNumber} (${formatBDT(order.totalAmount)})`
    : `[ADMIN NEW ORDER] ${order.orderNumber} — ${formatBDT(order.totalAmount)} (${order.customerInfo.fullName})`;

  const customerSummaryTable = `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;background-color:${BRAND_COLORS.softBg};border:1px solid ${BRAND_COLORS.border};border-radius:12px;margin-bottom:14px;">
      <tr>
        <td style="padding:10px 14px;font-size:13px;border-bottom:1px solid ${BRAND_COLORS.border};"><strong>Order ID:</strong> ${escapeHtml(order.orderNumber)} (${escapeHtml(order.orderStatus)})</td>
      </tr>
      <tr>
        <td style="padding:10px 14px;font-size:13px;border-bottom:1px solid ${BRAND_COLORS.border};"><strong>Customer:</strong> ${escapeHtml(order.customerInfo.fullName)}</td>
      </tr>
      <tr>
        <td style="padding:10px 14px;font-size:13px;border-bottom:1px solid ${BRAND_COLORS.border};"><strong>Phone:</strong> ${escapeHtml(order.customerInfo.phone)} · <strong>Email:</strong> ${escapeHtml(order.customerInfo.email)}</td>
      </tr>
      <tr>
        <td style="padding:10px 14px;font-size:13px;">
          <strong>Full Delivery Address:</strong> ${escapeHtml(fullAddress)}
          ${order.customerInfo.instructions ? `<div style="margin-top:4px;color:${BRAND_COLORS.textMuted};">Instructions: ${escapeHtml(order.customerInfo.instructions)}</div>` : ''}
        </td>
      </tr>
    </table>
  `;

  const html = wrapShikderEmailShell({
    brandName,
    headerBadge: isCancel ? `Admin Alert · ${order.orderStatus}` : 'New Order Alert',
    headerTitle: isCancel
      ? `${order.orderStatus}: ${order.orderNumber}`
      : `New Order ${order.orderNumber} — ${formatBDT(order.totalAmount)}`,
    headerSubtitle: isCancel
      ? 'Customer or admin updated this order to a cancellation/return state.'
      : `${order.items.length} item(s) · ${getPaymentLabel(order)} · Ready to review and confirm.`,
    accentColor: isCancel ? BRAND_COLORS.danger : BRAND_COLORS.primaryDark,
    supportPhone: websiteSettings?.supportPhone,
    supportEmail: websiteSettings?.supportEmail,
    address: websiteSettings?.address,
    bodyHtml: `
      ${
        isCancel && reason
          ? `<div style="margin-bottom:14px;padding:12px 14px;border-radius:10px;background-color:${BRAND_COLORS.dangerBg};border:1px solid #FECACA;font-size:13px;">
               <strong style="color:${BRAND_COLORS.danger};">Cancellation / Return Reason:</strong> ${escapeHtml(reason)}
             </div>`
          : ''
      }
      ${customerSummaryTable}
      ${renderOrderItemsTableHtml(order)}
      <div style="margin-top:20px;text-align:center;">
        <a href="${escapeHtml(adminOrdersLink)}" style="display:inline-block;padding:12px 24px;background-color:${BRAND_COLORS.primary};color:#FFFFFF;text-decoration:none;border-radius:999px;font-weight:700;font-size:13px;">
          Open Admin Order Panel
        </a>
      </div>
    `,
  });

  return {subject, html};
}

async function dispatchEmailJs(params: {
  config: EmailNotificationSettings & {apiEndpoint: string};
  templateId: string;
  toEmail: string;
  toName: string;
  replyTo?: string;
  subject: string;
  htmlBody: string;
  order: Order;
  courierName?: string;
  trackingCode?: string;
  trackingUrl?: string;
  riderPhone?: string;
  reason?: string;
}): Promise<{ok: boolean; error?: string}> {
  const {config} = params;
  const payload = {
    service_id: config.serviceId,
    template_id: params.templateId,
    user_id: config.publicKey,
    template_params: {
      to_email: params.toEmail,
      to_name: params.toName,
      reply_to: params.replyTo || config.adminEmail,
      subject: params.subject,
      html_body: params.htmlBody,
      order_id: params.order.orderNumber,
      order_doc_id: params.order.id,
      order_status: params.order.orderStatus,
      total_amount: formatBDT(params.order.totalAmount),
      customer_name: params.order.customerInfo.fullName,
      customer_phone: params.order.customerInfo.phone,
      delivery_address: `${params.order.customerInfo.fullAddress}, ${params.order.customerInfo.district}`,
      tracking_code: params.trackingCode ?? params.order.trackingCode ?? '',
      courier_name: params.courierName ?? params.order.courierName ?? '',
      tracking_url: params.trackingUrl ?? params.order.trackingUrl ?? '',
      rider_phone: params.riderPhone ?? params.order.riderPhone ?? '',
      reason: params.reason ?? params.order.statusReason ?? '',
    },
  };

  try {
    const res = await fetch(config.apiEndpoint, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      return {
        ok: false,
        error: `EmailJS HTTP ${res.status}${errText ? `: ${errText.slice(0, 140)}` : ''}`,
      };
    }
    return {ok: true};
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Network error sending email via EmailJS',
    };
  }
}

export interface EmailDispatchBatchResult {
  logs: EmailLogEntry[];
  sentCount: number;
  failedCount: number;
  skippedCount: number;
  summaryMessage: string;
}

/**
 * Triggers all automated HTML emails required for a given order event.
 * Never throws so checkout and admin status updates always stay reliable.
 */
export async function sendOrderEmailNotifications(params: {
  event: EmailNotificationEvent;
  order: Order;
  websiteSettings?: WebsiteSettings;
  shippingSettings?: ShippingSettings;
  courierName?: string;
  trackingCode?: string;
  trackingUrl?: string;
  riderPhone?: string;
  reason?: string;
}): Promise<EmailDispatchBatchResult> {
  const {event, order, websiteSettings, shippingSettings} = params;
  const config = resolveEmailConfig(websiteSettings);
  const nowIso = new Date().toISOString();
  const logs: EmailLogEntry[] = [];

  const sendAdminCopy = event === 'NEW_ORDER' || event === 'CANCELLED_RETURNED';
  const customerContent = buildCustomerEmailHtml({
    event,
    order,
    websiteSettings,
    shippingSettings,
    courierName: params.courierName,
    trackingCode: params.trackingCode,
    trackingUrl: params.trackingUrl,
    riderPhone: params.riderPhone,
    reason: params.reason,
  });

  const jobs: Array<{
    role: 'customer' | 'admin';
    toEmail: string;
    toName: string;
    replyTo: string;
    templateId: string;
    subject: string;
    html: string;
  }> = [];

  if (order.customerInfo.email?.includes('@')) {
    jobs.push({
      role: 'customer',
      toEmail: order.customerInfo.email.trim(),
      toName: order.customerInfo.fullName || 'Customer',
      replyTo: config.adminEmail,
      templateId: config.customerTemplateId,
      subject: customerContent.subject,
      html: customerContent.html,
    });
  }

  if (sendAdminCopy && config.adminEmail?.includes('@')) {
    const adminContent = buildAdminEmailHtml({
      event: event === 'NEW_ORDER' ? 'NEW_ORDER' : 'CANCELLED_RETURNED',
      order,
      websiteSettings,
      reason: params.reason,
    });
    jobs.push({
      role: 'admin',
      toEmail: config.adminEmail.trim(),
      toName: `${websiteSettings?.brandName || 'SHIKDER SHOP'} Admin`,
      replyTo: order.customerInfo.email || config.adminEmail,
      templateId: config.adminTemplateId,
      subject: adminContent.subject,
      html: adminContent.html,
    });
  }

  if (!isEmailConfigReady(config)) {
    const skipReason = !config.enabled
      ? 'Email notifications disabled in settings'
      : 'EmailJS keys not configured yet';
    for (const job of jobs) {
      logs.push({
        id: `eml-${Date.now()}-${job.role}-${Math.random().toString(36).slice(2, 6)}`,
        event,
        recipientRole: job.role,
        recipientEmail: job.toEmail,
        subject: job.subject.slice(0, 180),
        status: 'skipped',
        error: skipReason,
        timestamp: nowIso,
      });
    }
    console.warn(`[SHIKDER EMAIL] Skipped (${event} · ${order.orderNumber}): ${skipReason}`);
    return {
      logs,
      sentCount: 0,
      failedCount: 0,
      skippedCount: logs.length,
      summaryMessage: `Email alert skipped (${skipReason}).`,
    };
  }

  const results = await Promise.all(
    jobs.map(async (job) => {
      const outcome = await dispatchEmailJs({
        config,
        templateId: job.templateId,
        toEmail: job.toEmail,
        toName: job.toName,
        replyTo: job.replyTo,
        subject: job.subject,
        htmlBody: job.html,
        order,
        courierName: params.courierName,
        trackingCode: params.trackingCode,
        trackingUrl: params.trackingUrl,
        riderPhone: params.riderPhone,
        reason: params.reason,
      });
      const entry: EmailLogEntry = {
        id: `eml-${Date.now()}-${job.role}-${Math.random().toString(36).slice(2, 6)}`,
        event,
        recipientRole: job.role,
        recipientEmail: job.toEmail,
        subject: job.subject.slice(0, 180),
        status: outcome.ok ? 'sent' : 'failed',
        ...(outcome.error ? {error: outcome.error.slice(0, 200)} : {}),
        timestamp: new Date().toISOString(),
      };
      if (outcome.ok) {
        console.info(`[SHIKDER EMAIL] Sent ${event} to ${job.role} (${job.toEmail}) for ${order.orderNumber}`);
      } else {
        console.error(`[SHIKDER EMAIL] Failed ${event} to ${job.role} (${job.toEmail}): ${outcome.error}`);
      }
      return entry;
    })
  );

  logs.push(...results);
  const sentCount = logs.filter((l) => l.status === 'sent').length;
  const failedCount = logs.filter((l) => l.status === 'failed').length;
  const skippedCount = logs.filter((l) => l.status === 'skipped').length;

  let summaryMessage = 'Email notifications processed.';
  if (sentCount > 0 && failedCount === 0) {
    summaryMessage = `Email notification sent (${sentCount}/${logs.length}).`;
  } else if (sentCount > 0 && failedCount > 0) {
    summaryMessage = `Partial email delivery (${sentCount} sent, ${failedCount} failed).`;
  } else if (failedCount > 0) {
    const firstErr = logs.find((l) => l.error)?.error || 'Check EmailJS keys/template';
    summaryMessage = `Email failed: ${firstErr}`;
  }

  return {logs, sentCount, failedCount, skippedCount, summaryMessage};
}

/**
 * Sends a synthetic test email using the active EmailJS configuration.
 */
export async function sendTestOrderEmail(params: {
  websiteSettings?: WebsiteSettings;
  recipientEmail?: string;
}): Promise<{ok: boolean; message: string}> {
  const config = resolveEmailConfig(params.websiteSettings);
  if (!isEmailConfigReady(config)) {
    return {
      ok: false,
      message: 'Please configure Service ID, Customer Template ID, and Public Key first.',
    };
  }

  const targetEmail = (params.recipientEmail || config.adminEmail || '').trim();
  if (!targetEmail.includes('@')) {
    return {ok: false, message: 'Please enter a valid Admin / Test recipient email address.'};
  }

  const sampleOrder: Order = {
    id: 'test-order-preview',
    orderNumber: 'ORD-TEST-1001',
    idempotencyKey: 'test-order-preview',
    userId: 'admin-test',
    customerInfo: {
      fullName: 'Shikder Shop Test Customer',
      phone: '+8801996266204',
      email: targetEmail,
      division: 'Dhaka',
      district: 'Dhaka',
      upazila: 'Savar',
      area: 'Asuliya',
      fullAddress: 'Asuliya, Savar, Dhaka',
    },
    items: [
      {
        productId: 'test-prod-1',
        name: 'SHIKDER Signature Wireless Earbuds',
        slug: 'shikder-wireless-earbuds',
        image: '',
        sku: 'SHK-TEST',
        variantLabel: 'Emerald · Standard',
        unitPrice: 1490,
        quantity: 1,
        lineTotal: 1490,
      },
    ],
    subtotal: 1490,
    discountAmount: 0,
    deliveryCharge: 80,
    totalAmount: 1570,
    paymentMethod: 'cod',
    paymentStatus: 'unpaid',
    orderStatus: 'Pending',
    timeline: [],
  };

  const rendered = buildCustomerEmailHtml({
    event: 'NEW_ORDER',
    order: sampleOrder,
    websiteSettings: params.websiteSettings,
  });

  const outcome = await dispatchEmailJs({
    config,
    templateId: config.customerTemplateId,
    toEmail: targetEmail,
    toName: 'Shikder Shop Admin Test',
    replyTo: config.adminEmail,
    subject: `[TEST] ${rendered.subject}`,
    htmlBody: rendered.html,
    order: sampleOrder,
  });

  if (!outcome.ok) {
    return {ok: false, message: outcome.error || 'Test email failed.'};
  }
  return {ok: true, message: `Test HTML email sent to ${targetEmail}!`};
}
