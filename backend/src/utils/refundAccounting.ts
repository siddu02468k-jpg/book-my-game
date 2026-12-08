import crypto from 'crypto';
import { Booking, ManualRefundAuditRecord, RefundRequestRecord } from '../types';
import {
  ConfirmManualRefundInput,
  FinalizeRefundInput,
  ReserveRefundInput,
  ReserveRefundResult,
} from '../db/types';
import { roundCurrency, validateManualRefundReference } from './validation';

export function isPendingRefundStatus(status: RefundRequestRecord['status']): boolean {
  return (
    status === 'reserved' ||
    status === 'pending' ||
    status === 'manual_pending' ||
    status === 'timeout_unknown'
  );
}

/**
 * Recomputes requested, pending, and failed summary totals from the per-request ledger.
 * Never alters `booking.refundAmount` (which tracks only confirmed processed refunds).
 */
export function recomputeRefundTotals(booking: Booking): void {
  const requests = Array.isArray(booking.refundRequests) ? booking.refundRequests : [];
  let pending = 0;
  let failed = 0;
  let totalRequested = 0;

  for (const r of requests) {
    const amt = Number(r.amount || 0);
    totalRequested += amt;
    if (isPendingRefundStatus(r.status)) {
      pending += amt;
    } else if (r.status === 'failed') {
      failed += amt;
    }
  }

  booking.pendingRefundAmount = roundCurrency(pending);
  booking.failedRefundAmount = roundCurrency(failed);
  booking.requestedRefundAmount = roundCurrency(Math.max(totalRequested, Number(booking.refundAmount || 0)));
}

function resolvePendingBookingRefundStatus(booking: Booking): Booking['refundStatus'] {
  const requests = booking.refundRequests || [];
  if (requests.some((r) => r.status === 'reserved' || r.status === 'pending' || r.status === 'timeout_unknown')) {
    return 'refund_initiated';
  }
  if (requests.some((r) => r.status === 'manual_pending')) {
    return 'manual_refund_required';
  }
  return Number(booking.refundAmount || 0) > 0 ? 'refunded' : booking.refundStatus || 'none';
}

/**
 * Atomically checks remaining refundable balance and reserves a new refund request (or replays idempotently).
 * Mutates a cloned copy of `booking` so stores can commit atomically inside their transaction boundary.
 */
export function applyReserveRefund(booking: Booking, input: ReserveRefundInput): ReserveRefundResult {
  const nowIso = new Date().toISOString();
  const cloned: Booking = {
    ...booking,
    processedRefundIds: Array.isArray(booking.processedRefundIds) ? [...booking.processedRefundIds] : [],
    refundRequests: Array.isArray(booking.refundRequests) ? booking.refundRequests.map((r) => ({ ...r })) : [],
  };
  const requests = cloned.refundRequests!;
  const confirmedRefunded = roundCurrency(cloned.refundAmount || 0);

  if (input.idempotencyKey) {
    const cleanKey = input.idempotencyKey.trim();
    const existing = requests.find((r) => r.idempotencyKey === cleanKey);
    if (existing) {
      if (input.requestedAmount !== undefined && input.requestedAmount !== null) {
        const reqNum = Number(input.requestedAmount);
        if (!Number.isFinite(reqNum) || reqNum <= 0) {
          return { ok: false, status: 400, error: 'Refund amount must be greater than ₹0.' };
        }
        if (Math.abs(roundCurrency(reqNum) - existing.amount) > 0.01) {
          return {
            ok: false,
            status: 409,
            error: `Idempotency key "${cleanKey}" was already used for ₹${existing.amount} (cannot reuse for ₹${roundCurrency(reqNum)}).`,
          };
        }
      }
      recomputeRefundTotals(cloned);
      return {
        ok: true,
        idempotentReplay: true,
        booking: cloned,
        refundRequest: existing,
        isFullRefundAfterApply: roundCurrency(confirmedRefunded + existing.amount) >= cloned.amount - 0.01,
      };
    }
  }

  const maxWithoutPending = roundCurrency(Math.max(0, cloned.amount - confirmedRefunded));
  if (
    (cloned.refundStatus === 'refunded' && maxWithoutPending <= 0.01) ||
    (cloned.paymentStatus === 'refunded' && maxWithoutPending <= 0.01)
  ) {
    return {
      ok: false,
      status: 409,
      error: `Customer refund was already fully processed${cloned.razorpayRefundId ? ` (Refund ID: ${cloned.razorpayRefundId})` : ''}.`,
    };
  }

  if (cloned.paymentStatus !== 'paid') {
    return {
      ok: false,
      status: 400,
      error: 'Only paid bookings can receive a customer refund.',
    };
  }

  const activePending = roundCurrency(
    requests.filter((r) => isPendingRefundStatus(r.status)).reduce((sum, r) => sum + Number(r.amount || 0), 0)
  );
  const remainingAvailable = roundCurrency(Math.max(0, maxWithoutPending - activePending));

  let reserveAmount = remainingAvailable;
  if (input.requestedAmount !== undefined && input.requestedAmount !== null) {
    const num = Number(input.requestedAmount);
    if (!Number.isFinite(num) || num <= 0) {
      return { ok: false, status: 400, error: 'Refund amount must be greater than ₹0.' };
    }
    reserveAmount = roundCurrency(num);
    if (reserveAmount > maxWithoutPending + 0.01) {
      return {
        ok: false,
        status: 400,
        error: `Requested refund ₹${reserveAmount} exceeds remaining refundable balance (₹${maxWithoutPending}).`,
      };
    }
    if (reserveAmount > remainingAvailable + 0.01) {
      return {
        ok: false,
        status: 409,
        error: `Requested refund ₹${reserveAmount} exceeds unreserved refundable balance (₹${remainingAvailable}) while ₹${activePending} is pending confirmation.`,
      };
    }
  } else if (remainingAvailable <= 0.01) {
    return {
      ok: false,
      status: 409,
      error:
        activePending > 0
          ? 'A refund request is already pending confirmation for this booking.'
          : 'Customer refund was already fully processed.',
    };
  }

  const newRecord: RefundRequestRecord = {
    requestId: `rfreq_${crypto.randomUUID()}`,
    idempotencyKey: input.idempotencyKey ? input.idempotencyKey.trim() : undefined,
    amount: reserveAmount,
    status: 'reserved',
    actorId: input.actorId,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  requests.push(newRecord);
  cloned.refundRequests = requests;
  cloned.refundStatus = 'refund_initiated';
  recomputeRefundTotals(cloned);

  return {
    ok: true,
    idempotentReplay: false,
    booking: cloned,
    refundRequest: newRecord,
    isFullRefundAfterApply: roundCurrency(confirmedRefunded + reserveAmount) >= cloned.amount - 0.01,
  };
}

export interface FinalizeRefundPlan {
  changed: boolean;
  duplicateRefundId: boolean;
  shouldReverseCommission: boolean;
  reverseRatio: number;
  booking: Booking;
  appliedDelta: number;
}

/**
 * Transitions a reserved/pending refund request (or records an external verified refund webhook)
 * without prematurely crediting pending or manual refunds before confirmation.
 */
export function applyFinalizeRefund(booking: Booking, input: FinalizeRefundInput): FinalizeRefundPlan {
  const nowIso = new Date().toISOString();
  const cloned: Booking = {
    ...booking,
    processedRefundIds: Array.isArray(booking.processedRefundIds) ? [...booking.processedRefundIds] : [],
    refundRequests: Array.isArray(booking.refundRequests) ? booking.refundRequests.map((r) => ({ ...r })) : [],
  };
  const requests = cloned.refundRequests!;

  const findRequestIndex = (): number => {
    if (input.requestId) {
      const idx = requests.findIndex((r) => r.requestId === input.requestId);
      if (idx >= 0) return idx;
    }
    if (input.refundRequestIdNote) {
      const idx = requests.findIndex((r) => r.requestId === input.refundRequestIdNote);
      if (idx >= 0) return idx;
    }
    if (input.razorpayRefundId) {
      const idx = requests.findIndex((r) => r.razorpayRefundId === input.razorpayRefundId);
      if (idx >= 0) return idx;
    }
    return -1;
  };

  const idx = findRequestIndex();

  if (input.outcome === 'pending') {
    if (idx === -1) {
      recomputeRefundTotals(cloned);
      return { changed: false, duplicateRefundId: false, shouldReverseCommission: false, reverseRatio: 0, booking: cloned, appliedDelta: 0 };
    }
    const req = requests[idx];
    if (req.status === 'processed' || req.status === 'failed') {
      recomputeRefundTotals(cloned);
      return { changed: false, duplicateRefundId: false, shouldReverseCommission: false, reverseRatio: 0, booking: cloned, appliedDelta: 0 };
    }
    req.status = 'pending';
    if (input.razorpayRefundId) req.razorpayRefundId = input.razorpayRefundId;
    req.updatedAt = nowIso;
    if (input.razorpayRefundId) cloned.razorpayRefundId = input.razorpayRefundId;
    cloned.refundStatus = 'refund_initiated';
    recomputeRefundTotals(cloned);
    return { changed: true, duplicateRefundId: false, shouldReverseCommission: false, reverseRatio: 0, booking: cloned, appliedDelta: 0 };
  }

  // Manual refunds (UPI / pay_at_venue / unconfigured Razorpay) enter 'manual_pending' and MUST wait for authorized confirmation
  if (input.outcome === 'manual_required') {
    if (idx === -1) {
      recomputeRefundTotals(cloned);
      return { changed: false, duplicateRefundId: false, shouldReverseCommission: false, reverseRatio: 0, booking: cloned, appliedDelta: 0 };
    }
    const req = requests[idx];
    if (req.status === 'processed' || req.status === 'failed') {
      recomputeRefundTotals(cloned);
      return { changed: false, duplicateRefundId: false, shouldReverseCommission: false, reverseRatio: 0, booking: cloned, appliedDelta: 0 };
    }
    req.status = 'manual_pending';
    req.updatedAt = nowIso;
    if (input.targetBookingStatus === 'cancelled') {
      cloned.status = 'cancelled';
      cloned.cancelledAt = cloned.cancelledAt || nowIso;
    }
    // NEVER modify confirmed refundAmount, paymentStatus ('paid'), or reverse commission here
    recomputeRefundTotals(cloned);
    cloned.refundStatus = resolvePendingBookingRefundStatus(cloned);
    return { changed: true, duplicateRefundId: false, shouldReverseCommission: false, reverseRatio: 0, booking: cloned, appliedDelta: 0 };
  }

  // Mismatched immediate Razorpay response -> flag admin, preserve reservation in 'pending' so webhook can reconcile
  if (input.outcome === 'discrepancy_held') {
    if (idx === -1) {
      recomputeRefundTotals(cloned);
      return { changed: false, duplicateRefundId: false, shouldReverseCommission: false, reverseRatio: 0, booking: cloned, appliedDelta: 0 };
    }
    const req = requests[idx];
    if (req.status === 'processed' || req.status === 'failed') {
      recomputeRefundTotals(cloned);
      return { changed: false, duplicateRefundId: false, shouldReverseCommission: false, reverseRatio: 0, booking: cloned, appliedDelta: 0 };
    }
    req.status = input.razorpayRefundId ? 'pending' : 'timeout_unknown';
    if (input.razorpayRefundId) {
      req.razorpayRefundId = input.razorpayRefundId;
      cloned.razorpayRefundId = input.razorpayRefundId;
    }
    req.error = input.error || input.resolutionNote;
    req.updatedAt = nowIso;
    cloned.requiresAdminResolution = true;
    cloned.resolutionNote =
      input.resolutionNote ||
      input.error ||
      `Razorpay refund response validation discrepancy for ${req.requestId}; reservation preserved for review.`;
    recomputeRefundTotals(cloned);
    cloned.refundStatus = 'refund_initiated';
    return { changed: true, duplicateRefundId: false, shouldReverseCommission: false, reverseRatio: 0, booking: cloned, appliedDelta: 0 };
  }

  if (input.outcome === 'timeout_unknown') {
    if (idx === -1) {
      recomputeRefundTotals(cloned);
      return { changed: false, duplicateRefundId: false, shouldReverseCommission: false, reverseRatio: 0, booking: cloned, appliedDelta: 0 };
    }
    const req = requests[idx];
    if (req.status === 'processed' || req.status === 'failed') {
      recomputeRefundTotals(cloned);
      return { changed: false, duplicateRefundId: false, shouldReverseCommission: false, reverseRatio: 0, booking: cloned, appliedDelta: 0 };
    }
    req.status = 'timeout_unknown';
    req.error = input.error || 'Network timeout communicating with Razorpay';
    req.updatedAt = nowIso;
    cloned.refundStatus = 'refund_initiated';
    cloned.requiresAdminResolution = true;
    cloned.resolutionNote =
      input.resolutionNote ||
      `Refund request ${req.requestId} timed out awaiting Razorpay response. Reservation (₹${req.amount}) held pending reconciliation to prevent duplicate refunds.`;
    recomputeRefundTotals(cloned);
    return { changed: true, duplicateRefundId: false, shouldReverseCommission: false, reverseRatio: 0, booking: cloned, appliedDelta: 0 };
  }

  if (input.outcome === 'failed') {
    if (idx === -1) {
      if (cloned.paymentStatus === 'refunded' || cloned.refundStatus === 'refunded') {
        return { changed: false, duplicateRefundId: false, shouldReverseCommission: false, reverseRatio: 0, booking: cloned, appliedDelta: 0 };
      }
      if (input.razorpayRefundId) cloned.razorpayRefundId = input.razorpayRefundId;
      recomputeRefundTotals(cloned);
      cloned.refundStatus = (cloned.pendingRefundAmount || 0) > 0 ? resolvePendingBookingRefundStatus(cloned) : 'refund_failed';
      return { changed: true, duplicateRefundId: false, shouldReverseCommission: false, reverseRatio: 0, booking: cloned, appliedDelta: 0 };
    }
    const req = requests[idx];
    if (req.status === 'processed' || req.status === 'failed') {
      recomputeRefundTotals(cloned);
      return { changed: false, duplicateRefundId: false, shouldReverseCommission: false, reverseRatio: 0, booking: cloned, appliedDelta: 0 };
    }
    req.status = 'failed';
    if (input.razorpayRefundId) req.razorpayRefundId = input.razorpayRefundId;
    if (input.error) req.error = input.error;
    req.updatedAt = nowIso;
    if (input.razorpayRefundId) cloned.razorpayRefundId = input.razorpayRefundId;
    recomputeRefundTotals(cloned);
    cloned.refundStatus = (cloned.pendingRefundAmount || 0) > 0 ? resolvePendingBookingRefundStatus(cloned) : 'refund_failed';
    return { changed: true, duplicateRefundId: false, shouldReverseCommission: false, reverseRatio: 0, booking: cloned, appliedDelta: 0 };
  }

  // outcome === 'processed' (confirmed gateway refund only)
  if (input.razorpayRefundId && cloned.processedRefundIds!.includes(input.razorpayRefundId)) {
    recomputeRefundTotals(cloned);
    return { changed: false, duplicateRefundId: true, shouldReverseCommission: false, reverseRatio: 0, booking: cloned, appliedDelta: 0 };
  }

  let appliedDelta = 0;
  if (idx >= 0) {
    const req = requests[idx];
    if (req.status === 'processed') {
      recomputeRefundTotals(cloned);
      return { changed: false, duplicateRefundId: true, shouldReverseCommission: false, reverseRatio: 0, booking: cloned, appliedDelta: 0 };
    }
    appliedDelta = roundCurrency(input.confirmedAmount ?? req.amount);
    req.status = 'processed';
    if (input.razorpayRefundId) req.razorpayRefundId = input.razorpayRefundId;
    req.confirmedAmount = appliedDelta;
    req.error = undefined;
    req.updatedAt = nowIso;
  } else {
    appliedDelta = roundCurrency(input.confirmedAmount || 0);
    if (appliedDelta <= 0) {
      recomputeRefundTotals(cloned);
      return { changed: false, duplicateRefundId: false, shouldReverseCommission: false, reverseRatio: 0, booking: cloned, appliedDelta: 0 };
    }
    requests.push({
      requestId: `rfreq_wh_${crypto.randomUUID()}`,
      amount: appliedDelta,
      status: 'processed',
      razorpayRefundId: input.razorpayRefundId,
      actorId: input.actorId || 'razorpay_webhook',
      confirmedAmount: appliedDelta,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
  }

  const prevConfirmed = roundCurrency(cloned.refundAmount || 0);
  const cumulativeRefund = roundCurrency(prevConfirmed + appliedDelta);
  cloned.refundAmount = cumulativeRefund;

  if (input.razorpayRefundId) {
    cloned.razorpayRefundId = input.razorpayRefundId;
    cloned.processedRefundIds!.push(input.razorpayRefundId);
  }

  recomputeRefundTotals(cloned);

  const isFullRefund = cumulativeRefund >= cloned.amount - 0.01;
  const reverseRatio = isFullRefund
    ? 1
    : cloned.amount > 0
      ? Math.min(1, appliedDelta / cloned.amount)
      : 1;

  if (isFullRefund) {
    cloned.status = input.targetBookingStatus || 'cancelled';
    cloned.paymentStatus = 'refunded';
    cloned.cancelledAt = cloned.cancelledAt || nowIso;
  } else {
    cloned.paymentStatus = 'paid';
  }

  cloned.refundStatus = (cloned.pendingRefundAmount || 0) > 0 ? resolvePendingBookingRefundStatus(cloned) : 'refunded';
  cloned.refundedAt = nowIso;

  return {
    changed: true,
    duplicateRefundId: false,
    shouldReverseCommission: true,
    reverseRatio,
    booking: cloned,
    appliedDelta,
  };
}

export type ConfirmManualRefundPlan =
  | {
      ok: true;
      booking: Booking;
      confirmedRequest: RefundRequestRecord;
      auditRecord: ManualRefundAuditRecord;
      reverseRatio: number;
      confirmedDelta: number;
    }
  | {
      ok: false;
      status: number;
      error: string;
      booking: Booking;
    };

/**
 * Confirms an existing pending manual refund request after payout is completed by an authorized operator/admin.
 * Requires a valid non-empty payout reference, records confirmedBy/confirmedAt/confirmedAmount + immutable audit entry,
 * updates confirmed refundAmount, and reverses proportional 5% commission.
 */
export function applyConfirmManualRefund(
  booking: Booking,
  input: ConfirmManualRefundInput
): ConfirmManualRefundPlan {
  const nowIso = new Date().toISOString();
  const cloned: Booking = {
    ...booking,
    processedRefundIds: Array.isArray(booking.processedRefundIds) ? [...booking.processedRefundIds] : [],
    refundRequests: Array.isArray(booking.refundRequests) ? booking.refundRequests.map((r) => ({ ...r })) : [],
  };

  const refCheck = validateManualRefundReference(input.reference);
  if (!refCheck.ok) {
    return {
      ok: false,
      status: 400,
      error: refCheck.error,
      booking: cloned,
    };
  }

  const previousRefundStatus: NonNullable<Booking['refundStatus']> = booking.refundStatus || 'none';
  const requests = cloned.refundRequests!;

  let targetIdx = -1;
  if (input.requestId) {
    targetIdx = requests.findIndex((r) => r.requestId === input.requestId);
    if (targetIdx === -1) {
      return {
        ok: false,
        status: 404,
        error: `Manual refund request "${input.requestId}" was not found on booking ${cloned.bookingRef}.`,
        booking: cloned,
      };
    }
    const found = requests[targetIdx];
    if (found.status === 'processed') {
      return {
        ok: false,
        status: 409,
        error: `Manual refund request ${found.requestId} was already confirmed${found.confirmedBy ? ` by ${found.confirmedBy}` : ''}${found.confirmedAt ? ` at ${found.confirmedAt}` : ''}.`,
        booking: cloned,
      };
    }
    if (found.status !== 'manual_pending') {
      return {
        ok: false,
        status: 409,
        error: `Refund request ${found.requestId} is in state "${found.status}" and is not awaiting manual confirmation.`,
        booking: cloned,
      };
    }
  } else {
    const activeManualIndices: number[] = [];
    requests.forEach((r, idx) => {
      if (r.status === 'manual_pending') activeManualIndices.push(idx);
    });

    if (activeManualIndices.length === 0) {
      const alreadyConfirmed = requests.some((r) => r.confirmedAt || (r.status === 'processed' && !r.razorpayRefundId));
      if (alreadyConfirmed || cloned.refundStatus === 'refunded' || cloned.paymentStatus === 'refunded') {
        return {
          ok: false,
          status: 409,
          error: `Manual refund has already been confirmed for booking ${cloned.bookingRef}.`,
          booking: cloned,
        };
      }
      return {
        ok: false,
        status: 400,
        error: `No pending manual refund request found for booking ${cloned.bookingRef}. Initiate a refund request first.`,
        booking: cloned,
      };
    }

    if (activeManualIndices.length > 1) {
      if (input.amount !== undefined && input.amount !== null) {
        const num = roundCurrency(Number(input.amount));
        const matched = activeManualIndices.filter((idx) => Math.abs(requests[idx].amount - num) <= 0.01);
        if (matched.length === 0) {
          return {
            ok: false,
            status: 400,
            error: `No pending manual refund matching ₹${num} found on booking ${cloned.bookingRef}.`,
            booking: cloned,
          };
        }
        targetIdx = matched[0];
      } else {
        return {
          ok: false,
          status: 400,
          error: `Multiple pending manual refund requests exist on booking ${cloned.bookingRef}; specify requestId to confirm.`,
          booking: cloned,
        };
      }
    } else {
      targetIdx = activeManualIndices[0];
    }
  }

  const targetReq = requests[targetIdx];
  if (input.amount !== undefined && input.amount !== null) {
    const num = Number(input.amount);
    if (!Number.isFinite(num) || num <= 0) {
      return { ok: false, status: 400, error: 'Confirmed refund amount must be greater than ₹0.', booking: cloned };
    }
    if (Math.abs(roundCurrency(num) - targetReq.amount) > 0.01) {
      return {
        ok: false,
        status: 400,
        error: `Confirmed amount (₹${roundCurrency(num)}) does not match pending manual refund request ${targetReq.requestId} (₹${targetReq.amount}).`,
        booking: cloned,
      };
    }
  }

  const confirmedDelta = roundCurrency(targetReq.amount);
  targetReq.status = 'processed';
  targetReq.confirmedBy = input.actorId;
  targetReq.confirmedAt = nowIso;
  targetReq.confirmedAmount = confirmedDelta;
  targetReq.reference = refCheck.reference;
  targetReq.updatedAt = nowIso;

  const prevConfirmed = roundCurrency(cloned.refundAmount || 0);
  const cumulativeRefund = roundCurrency(prevConfirmed + confirmedDelta);
  cloned.refundAmount = cumulativeRefund;
  cloned.manualRefundConfirmedBy = input.actorId;
  cloned.manualRefundConfirmedAt = nowIso;
  cloned.refundedAt = nowIso;

  recomputeRefundTotals(cloned);

  const isFullRefund = cumulativeRefund >= cloned.amount - 0.01;
  const reverseRatio = isFullRefund
    ? 1
    : cloned.amount > 0
      ? Math.min(1, confirmedDelta / cloned.amount)
      : 1;

  if (isFullRefund) {
    cloned.status = input.targetBookingStatus || 'cancelled';
    cloned.paymentStatus = 'refunded';
    cloned.cancelledAt = cloned.cancelledAt || nowIso;
  } else {
    cloned.paymentStatus = 'paid';
  }

  const resultingRefundStatus: NonNullable<Booking['refundStatus']> =
    (cloned.pendingRefundAmount || 0) > 0 ? resolvePendingBookingRefundStatus(cloned)! : 'refunded';
  cloned.refundStatus = resultingRefundStatus;

  const auditRecord: ManualRefundAuditRecord = {
    id: `mra_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
    bookingId: cloned.id,
    refundRequestId: targetReq.requestId,
    refundAmount: confirmedDelta,
    paymentMethod: cloned.paymentMethod,
    reference: refCheck.reference,
    confirmedBy: input.actorId,
    confirmedAt: nowIso,
    previousRefundStatus,
    resultingRefundStatus,
  };

  return {
    ok: true,
    booking: cloned,
    confirmedRequest: targetReq,
    auditRecord,
    reverseRatio,
    confirmedDelta,
  };
}
