import React, {useCallback, useState} from 'react';
import {Link, useParams} from 'react-router-dom';
import {ArrowLeft, ExternalLink, Mail, Phone, Truck} from 'lucide-react';
import {useStore} from '../context/StoreContext';
import {
  appendOrderEmailLogs,
  cancelCustomerOrder,
  requestCustomerReturn,
} from '../services/firestoreService';
import {formatBDT, formatDhakaDateTime, sanitizeHttpUrl} from '../lib/bd-locations';
import {sendOrderEmailNotifications} from '../lib/emailNotifications';
import type {Order} from '../types/ecommerce';
import {ImageWithFallback} from '../components/ImageWithFallback';
import {OrderTracker} from '../components/OrderTracker';
import {OrderProgressTracker} from '../components/OrderProgressTracker';

export const OrderDetailPage: React.FC = () => {
  const {orderId = ''} = useParams<{orderId: string}>();
  const {showToast, websiteSettings, shippingSettings} = useStore();
  const [order, setOrder] = useState<Order | null>(null);
  const [returnReason, setReturnReason] = useState('');
  const [showReturnBox, setShowReturnBox] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [showCancelBox, setShowCancelBox] = useState(false);
  const [busyAction, setBusyAction] = useState(false);

  const handleOrderUpdate = useCallback((nextOrder: Order | null) => {
    setOrder(nextOrder);
  }, []);

  const handleCancel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!order) return;
    setBusyAction(true);
    try {
      const reasonText = cancelReason.trim() || 'Cancelled by customer prior to dispatch';
      const updatedOrder = await cancelCustomerOrder(order, reasonText);
      const emailRes = await sendOrderEmailNotifications({
        event: 'CANCELLED_RETURNED',
        order: updatedOrder,
        websiteSettings,
        shippingSettings,
        reason: reasonText,
      });
      await appendOrderEmailLogs(updatedOrder.id, updatedOrder.emailLogs, emailRes.logs);
      setShowCancelBox(false);
      setCancelReason('');
      showToast(
        emailRes.sentCount > 0 || emailRes.failedCount > 0
          ? `Order cancelled · ${emailRes.summaryMessage}`
          : 'Order cancelled'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not cancel order');
    } finally {
      setBusyAction(false);
    }
  };

  const handleReturn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!order) return;
    if (returnReason.trim().length < 5) {
      showToast('Please explain the return reason (min 5 characters)');
      return;
    }
    setBusyAction(true);
    try {
      const reasonText = returnReason.trim();
      const updatedOrder = await requestCustomerReturn(order, reasonText);
      const emailRes = await sendOrderEmailNotifications({
        event: 'CANCELLED_RETURNED',
        order: updatedOrder,
        websiteSettings,
        shippingSettings,
        reason: reasonText,
      });
      await appendOrderEmailLogs(updatedOrder.id, updatedOrder.emailLogs, emailRes.logs);
      setShowReturnBox(false);
      setReturnReason('');
      showToast(
        emailRes.sentCount > 0 || emailRes.failedCount > 0
          ? `Return request submitted · ${emailRes.summaryMessage}`
          : 'Return request submitted'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to submit return request');
    } finally {
      setBusyAction(false);
    }
  };

  return (
    <div className="max-w-4xl mx-auto px-4 py-6 flex flex-col gap-6">
      <div className="flex items-center justify-between gap-3">
        <Link to="/orders" className="inline-flex items-center gap-1.5 text-sm font-semibold text-light-primary dark:text-dark-primary">
          <ArrowLeft className="w-4 h-4" /> My Orders
        </Link>
        {order && <span className="font-mono text-sm font-bold">{order.orderNumber}</span>}
      </div>

      {/* Visual 3-Stage Order Progress Tracker (Pending -> Shipped -> Delivered) */}
      {order && <OrderProgressTracker order={order} />}

      {/* Live Firestore Order Tracking */}
      <OrderTracker orderId={orderId} onOrderUpdate={handleOrderUpdate} hideSteps />

      {order && (
        <>
          {/* Courier / Rider Dispatch Details */}
          {(order.courierName || order.trackingCode || order.riderPhone || order.trackingUrl || order.statusReason) && (
            <section className="rounded-2xl bg-light-surface-container-lowest dark:bg-dark-surface-container-low border border-light-outline-variant dark:border-dark-outline-variant p-5 flex flex-col gap-2 text-sm">
              <div className="flex items-center gap-2 font-headline font-bold text-base">
                <Truck className="w-4 h-4 text-light-primary dark:text-dark-primary" />
                <span>Dispatch &amp; Courier Details</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                {order.courierName && (
                  <p>
                    <span className="text-light-on-surface-variant dark:text-dark-on-surface-variant">Courier:</span>{' '}
                    <span className="font-semibold">{order.courierName}</span>
                  </p>
                )}
                {order.trackingCode && (
                  <p>
                    <span className="text-light-on-surface-variant dark:text-dark-on-surface-variant">Tracking ID:</span>{' '}
                    <span className="font-mono font-semibold">{order.trackingCode}</span>
                  </p>
                )}
                {order.riderPhone && (
                  <p className="inline-flex items-center gap-1.5">
                    <Phone className="w-3.5 h-3.5 text-light-primary" />
                    <span>Rider Phone:</span>{' '}
                    <span className="font-mono font-semibold">{order.riderPhone}</span>
                  </p>
                )}
                {(() => {
                  const safeTrackUrl = sanitizeHttpUrl(order.trackingUrl);
                  return safeTrackUrl ? (
                    <a
                      href={safeTrackUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-semibold text-light-primary dark:text-dark-primary underline"
                    >
                      Track Parcel Live <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  ) : null;
                })()}
              </div>
              {order.statusReason && (
                <p className="mt-1 rounded-lg bg-light-surface-container-low dark:bg-dark-surface-container px-3 py-2 text-xs">
                  <span className="font-semibold">Status Note / Reason:</span> {order.statusReason}
                </p>
              )}
            </section>
          )}

          {/* Customer Actions */}
          {(['Pending', 'Confirmed'].includes(order.orderStatus) || order.orderStatus === 'Delivered') && (
            <section className="rounded-2xl bg-light-surface-container-low dark:bg-dark-surface-container border border-light-outline-variant dark:border-dark-outline-variant p-5 flex flex-col gap-3">
              <div className="flex flex-wrap gap-2">
                {['Pending', 'Confirmed'].includes(order.orderStatus) && (
                  <button
                    type="button"
                    disabled={busyAction}
                    onClick={() => {
                      setShowCancelBox((s) => !s);
                      setShowReturnBox(false);
                    }}
                    className="px-4 py-2 rounded-full border border-light-error text-light-error text-xs font-semibold disabled:opacity-60"
                  >
                    Request Cancellation
                  </button>
                )}
                {order.orderStatus === 'Delivered' && (
                  <button
                    type="button"
                    disabled={busyAction}
                    onClick={() => {
                      setShowReturnBox((s) => !s);
                      setShowCancelBox(false);
                    }}
                    className="px-4 py-2 rounded-full border border-light-primary text-light-primary dark:text-dark-primary text-xs font-semibold disabled:opacity-60"
                  >
                    Request Return / Refund
                  </button>
                )}
              </div>

              {showCancelBox && (
                <form onSubmit={handleCancel} className="flex flex-col gap-2 pt-2">
                  <textarea
                    rows={2}
                    value={cancelReason}
                    onChange={(e) => setCancelReason(e.target.value)}
                    placeholder="Reason for cancellation (optional, sent to Shikder Shop admin)..."
                    className="rounded-lg px-3 py-2 text-sm bg-light-surface-container-lowest dark:bg-dark-surface-container-low border border-light-outline-variant dark:border-dark-outline-variant"
                  />
                  <button
                    type="submit"
                    disabled={busyAction}
                    className="self-start px-5 py-2 rounded-full bg-light-error text-white text-xs font-semibold disabled:opacity-60"
                  >
                    {busyAction ? 'Cancelling...' : 'Confirm Cancellation'}
                  </button>
                </form>
              )}

              {showReturnBox && (
                <form onSubmit={handleReturn} className="flex flex-col gap-2 pt-2">
                  <textarea
                    rows={2}
                    value={returnReason}
                    onChange={(e) => setReturnReason(e.target.value)}
                    placeholder="Describe why you want to return or refund this order..."
                    className="rounded-lg px-3 py-2 text-sm bg-light-surface-container-lowest dark:bg-dark-surface-container-low border border-light-outline-variant dark:border-dark-outline-variant"
                  />
                  <button
                    type="submit"
                    disabled={busyAction}
                    className="self-start px-5 py-2 rounded-full bg-light-primary text-light-on-primary text-xs font-semibold disabled:opacity-60"
                  >
                    {busyAction ? 'Submitting...' : 'Submit Return Request'}
                  </button>
                </form>
              )}
            </section>
          )}

          {/* Immutable Order Items Snapshot */}
          <section className="rounded-2xl bg-light-surface-container-lowest dark:bg-dark-surface-container-low border border-light-outline-variant dark:border-dark-outline-variant p-5 flex flex-col gap-3">
            <h2 className="font-headline text-base font-bold">Items Snapshot</h2>
            <div className="divide-y divide-light-outline-variant dark:divide-dark-outline-variant">
              {order.items.map((item, i) => (
                <div key={i} className="py-3 flex items-center gap-3">
                  <ImageWithFallback src={item.image} alt={item.name} className="w-12 h-12 rounded-lg object-cover shrink-0" />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-semibold truncate">{item.name}</p>
                    <p className="text-xs text-light-on-surface-variant dark:text-dark-on-surface-variant">
                      {item.variantLabel} · Qty {item.quantity} × {formatBDT(item.unitPrice)}
                    </p>
                  </div>
                  <span className="font-semibold text-sm tabular-nums">{formatBDT(item.lineTotal)}</span>
                </div>
              ))}
            </div>
            <dl className="pt-3 border-t border-light-outline-variant dark:border-dark-outline-variant flex flex-col gap-1.5 text-sm">
              <div className="flex justify-between"><dt>Subtotal</dt><dd className="tabular-nums">{formatBDT(order.subtotal)}</dd></div>
              <div className="flex justify-between"><dt>Discount</dt><dd className="text-success tabular-nums">-{formatBDT(order.discountAmount)}</dd></div>
              <div className="flex justify-between"><dt>Delivery</dt><dd className="tabular-nums">{formatBDT(order.deliveryCharge)}</dd></div>
              <div className="flex justify-between font-bold text-base pt-1">
                <dt>Total (Cash on Delivery)</dt>
                <dd className="text-light-primary dark:text-dark-primary tabular-nums">{formatBDT(order.totalAmount)}</dd>
              </div>
            </dl>
          </section>

          {/* Automated Email Activity Log */}
          {order.emailLogs && order.emailLogs.length > 0 && (
            <section className="rounded-2xl bg-light-surface-container-low dark:bg-dark-surface-container border border-light-outline-variant dark:border-dark-outline-variant p-5 flex flex-col gap-2">
              <div className="flex items-center gap-2 text-sm font-bold font-headline">
                <Mail className="w-4 h-4 text-light-primary dark:text-dark-primary" />
                <span>Email Notification History</span>
              </div>
              <div className="divide-y divide-light-outline-variant dark:divide-dark-outline-variant text-xs">
                {order.emailLogs.map((log) => (
                  <div key={log.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <span className="font-semibold uppercase">{log.recipientRole}</span> ·{' '}
                      <span className="font-mono">{log.recipientEmail}</span> ·{' '}
                      <span className="text-light-on-surface-variant dark:text-dark-on-surface-variant">{log.event}</span>
                    </div>
                    <span
                      className={`font-semibold uppercase ${
                        log.status === 'sent'
                          ? 'text-success'
                          : log.status === 'failed'
                          ? 'text-light-error'
                          : 'text-amber-600 dark:text-amber-400'
                      }`}
                    >
                      {log.status} · {formatDhakaDateTime(log.timestamp)}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
};

