import mongoose from 'mongoose';
import { Coupon, CouponUsage, CouponClaim } from '../models/Coupon.js';
import { PromotionUsage, PromotionClaim } from '../models/PromotionUsage.js';
import Promotion from '../models/Promotion.js';
import { HotDeal } from '../models/Misc.js';
import User from '../models/User.js';
import { AuditLog } from '../models/Misc.js';

const toObjectIdIfValid = (id) => {
  if (!id) return id;
  if (mongoose.Types.ObjectId.isValid(id)) return new mongoose.Types.ObjectId(id);
  return id;
};

const decrementCouponCountersSafely = async (couponId, restoredCouponIds, session) => {
  if (!couponId) return;
  const key = String(couponId);
  if (restoredCouponIds.has(key)) return;
  restoredCouponIds.add(key);

  await Coupon.updateOne(
    { _id: couponId, used_count: { $gt: 0 } },
    { $inc: { used_count: -1 } },
    { session }
  );
  await Coupon.updateOne(
    { _id: couponId, claimed_count: { $gt: 0 } },
    { $inc: { claimed_count: -1 } },
    { session }
  );
};

const decrementPromotionCountersSafely = async (promoId, restoredPromotionIds, session) => {
  if (!promoId) return;
  const key = String(promoId);
  if (restoredPromotionIds.has(key)) return;
  restoredPromotionIds.add(key);

  await Promotion.updateOne(
    { _id: promoId, usage_count: { $gt: 0 } },
    { $inc: { usage_count: -1 } },
    { session }
  );
  await Promotion.updateOne(
    { _id: promoId, claimed_count: { $gt: 0 } },
    { $inc: { claimed_count: -1 } },
    { session }
  );
};

/**
 * Restore a single voucher's usage counter (deduplicated & non-negative).
 * A voucher info object can be a coupon (has .code) or a promotion (has .id).
 */
async function restoreSingleVoucherCounter(voucherInfo, restoredCouponIds, restoredPromotionIds, session) {
  if (!voucherInfo) return;

  if (voucherInfo.code) {
    const normalizedCode = String(voucherInfo.code).trim().toUpperCase();
    const coupon = await Coupon.findOne({ code: normalizedCode }).session(session);
    if (coupon) {
      await decrementCouponCountersSafely(coupon._id, restoredCouponIds, session);
    }
    return;
  }

  const rawRefId = voucherInfo.id || voucherInfo.promotion_id || voucherInfo.coupon_id;
  const refId = toObjectIdIfValid(rawRefId);
  if (!refId) return;

  const promo = await Promotion.findById(refId).session(session);
  if (promo) {
    await decrementPromotionCountersSafely(promo._id, restoredPromotionIds, session);
  } else {
    const coupon = await Coupon.findById(refId).session(session);
    if (coupon) {
      await decrementCouponCountersSafely(coupon._id, restoredCouponIds, session);
    }
  }
}

/**
 * Restore coupon, promotion usage, claims, and usage records.
 * Deduplicates restored coupon/promotion IDs and guarantees counters never drop below 0.
 * Covers: coupon_code, applied_coupon, applied_promotions,
 *         product_voucher_applied, shipping_voucher_applied.
 */
export async function restorePromotionsAndCoupons(order, session) {
  const restoredCouponIds = new Set();
  const restoredPromotionIds = new Set();

  // 1. Revert primary coupon used_count and claimed_count
  if (order.coupon_code) {
    const coupon = await Coupon.findOne({ code: String(order.coupon_code).trim().toUpperCase() }).session(session);
    if (coupon) {
      await decrementCouponCountersSafely(coupon._id, restoredCouponIds, session);
    }
  } else if (order.applied_coupon && order.applied_coupon.coupon_id) {
    await decrementCouponCountersSafely(toObjectIdIfValid(order.applied_coupon.coupon_id), restoredCouponIds, session);
  }

  // 2. Revert applied promotions usage_count / claimed_count
  if (Array.isArray(order.applied_promotions)) {
    for (const promo of order.applied_promotions) {
      if (promo?.promotion_id) {
        await decrementPromotionCountersSafely(toObjectIdIfValid(promo.promotion_id), restoredPromotionIds, session);
      }
    }
  }

  // 3. Restore product_voucher_applied counter (deduplicated against primary coupon/promotions)
  if (order.product_voucher_applied) {
    await restoreSingleVoucherCounter(order.product_voucher_applied, restoredCouponIds, restoredPromotionIds, session);
  }

  // 4. Restore shipping_voucher_applied counter (deduplicated against primary coupon/promotions)
  if (order.shipping_voucher_applied) {
    await restoreSingleVoucherCounter(order.shipping_voucher_applied, restoredCouponIds, restoredPromotionIds, session);
  }

  // 5. Delete CouponUsage records for this order
  await CouponUsage.deleteMany({ order_id: order._id }).session(session);

  // 6. Delete PromotionUsage records for this order
  await PromotionUsage.deleteMany({ order_id: order._id }).session(session);

  // 7. Restore CouponClaims back to 'claimed' status
  await CouponClaim.updateMany(
    { used_order_id: order._id },
    { $set: { status: 'claimed' }, $unset: { used_order_id: 1 } }
  ).session(session);

  // 8. Restore PromotionClaims back to 'claimed' status
  await PromotionClaim.updateMany(
    { used_order_id: order._id },
    { $set: { status: 'claimed' }, $unset: { used_order_id: 1 } }
  ).session(session);
}

/**
 * Restore hot deal remaining quantity and decrement sold count without going negative.
 */
export async function restoreHotDealsForOrderItems(items, session) {
  for (const item of items || []) {
    if (item.hot_deal_id) {
      const q = Number(item.quantity) || 0;
      if (q <= 0) continue;
      const dealId = toObjectIdIfValid(item.hot_deal_id);
      const deal = await HotDeal.findById(dealId).session(session);
      if (deal) {
        const decSold = Math.min(Number(deal.sold_count || 0), q);
        await HotDeal.updateOne(
          { _id: deal._id },
          { $inc: { remaining_quantity: q, sold_count: -decSold } },
          { session }
        );
      }
    }
  }
}
