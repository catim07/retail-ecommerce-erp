import mongoose from 'mongoose';
import Order from '../models/Order.js';
import IdempotencyKey from '../models/IdempotencyKey.js';
import Cart from '../models/Cart.js';
import User from '../models/User.js';
import BranchProduct from '../models/BranchProduct.js';
import Product from '../models/Product.js';
import Branch from '../models/Branch.js';
import Promotion from '../models/Promotion.js';
import { Coupon, CouponUsage, CouponClaim } from '../models/Coupon.js';
import { PromotionUsage, PromotionClaim } from '../models/PromotionUsage.js';
import { paginateMeta } from '../utils/helpers.js';
import inventoryService from '../services/inventoryService.js';
import { calculateCheckoutTotals } from '../services/promotionCalculationService.js';
import { queueOrderSuccessEmail } from '../services/orderEmailService.js';
import { isValidVietnamPhone, normalizeVietnamPhone } from '../utils/validatePhone.js';
import { notifyOrderStatusChanged } from '../services/userNotificationService.js';
import { resolveEffectivePrice, resolveProductPricing } from '../services/pricingResolverService.js';
import { HotDeal } from '../models/Misc.js';
import { acquireLock, releaseLock } from '../services/redisService.js';
import { LoyaltyTransaction } from '../models/Loyalty.js';
import { PaymentMethod } from '../models/Payment.js';
import { calculateShippingDetails } from '../services/shippingFeeService.js';
import { restorePromotionsAndCoupons, restoreHotDealsForOrderItems } from '../services/orderHardeningService.js';

const escapeRegex = (str) => String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const normalizeBranchIdStr = (id) => {
  if (id === null || id === undefined) return '';
  const str = String(id).trim();
  if (str === 'HCM01' || str === '1') return '000000000000000000000001';
  if (str === '2') return '000000000000000000000002';
  if (str === '3') return '000000000000000000000003';
  if (str === '4') return '000000000000000000000004';
  return str;
};

const buildBranchIdCandidates = (rawBranchId) => {
  if (!rawBranchId) return [];
  const raw = String(rawBranchId).trim();
  const normalized = normalizeBranchIdStr(raw);
  const candidates = new Set([raw, normalized]);
  if (mongoose.Types.ObjectId.isValid(raw)) candidates.add(new mongoose.Types.ObjectId(raw));
  if (mongoose.Types.ObjectId.isValid(normalized)) candidates.add(new mongoose.Types.ObjectId(normalized));
  if (normalized === '000000000000000000000001') {
    candidates.add('1');
    candidates.add(1);
    candidates.add('HCM01');
  } else if (normalized === '000000000000000000000002') {
    candidates.add('2');
    candidates.add(2);
  } else if (normalized === '000000000000000000000003') {
    candidates.add('3');
    candidates.add(3);
  } else if (normalized === '000000000000000000000004') {
    candidates.add('4');
    candidates.add(4);
  }
  return Array.from(candidates);
};

const isShipperUser = (user) =>
  !!user && (String(user.role_key || '').toLowerCase() === 'shipper' || Number(user.role_id) === 6);

const isAdminStaffUser = (user) => {
  if (!user || isShipperUser(user)) return false;
  const roleId = Number(user.role_id);
  const roleKey = String(user.role_key || '').toLowerCase();
  if ([1, 2, 4, 5].includes(roleId)) return true;
  if (['super_admin', 'admin', 'manager', 'staff'].includes(roleKey)) return true;
  return false;
};

const isCustomerUser = (user) => !isShipperUser(user) && !isAdminStaffUser(user);

const isPositiveIntInRange = (value, min = 1, max = 999) =>
  typeof value !== 'boolean' &&
  value !== null &&
  value !== undefined &&
  value !== '' &&
  Number.isInteger(Number(value)) &&
  Number(value) >= min &&
  Number(value) <= max;

const startOptionalTransaction = async () => {
  let session = null;
  try {
    session = await mongoose.startSession();
    session.startTransaction();
  } catch (err) {
    if (session) {
      try { session.endSession(); } catch {}
    }
    session = null;
  }
  return {
    session,
    commit: async () => {
      if (session) {
        await session.commitTransaction();
        session.endSession();
        session = null;
      }
    },
    abort: async () => {
      if (session) {
        try {
          if (session.inTransaction()) {
            await session.abortTransaction();
          }
        } catch {}
        try { session.endSession(); } catch {}
        session = null;
      }
    },
  };
};

/**
 * Shared idempotent rollback for order cancellation, return, or refund.
 * Restores inventory + sold_count, Hot Deals, coupons/promotions, and reverses awarded loyalty points.
 */
const rollbackOrderResources = async (order, session, { reason = '', ip = '', trigger = 'order_cancel' } = {}) => {
  // 1. Restore inventory & revert sold_count (idempotent)
  if (!order.is_inventory_restored) {
    await inventoryService.restoreInventoryFromOrder(order.items, session, order._id);
    for (const item of order.items || []) {
      if (!item.branch_product_id) continue;
      const qty = Number(item.quantity) || 0;
      if (qty <= 0) continue;
      try {
        const bp = await BranchProduct.findById(item.branch_product_id).session(session);
        if (bp) {
          const decBp = Math.min(Number(bp.sold_count || 0), qty);
          if (decBp > 0) {
            await BranchProduct.updateOne({ _id: bp._id }, { $inc: { sold_count: -decBp } }, { session });
          }
          if (bp.product_id) {
            const p = await Product.findById(bp.product_id).session(session);
            if (p) {
              const decP = Math.min(Number(p.sold_count || 0), qty);
              if (decP > 0) {
                await Product.updateOne({ _id: p._id }, { $inc: { sold_count: -decP } }, { session });
              }
            }
          }
        }
      } catch (e) {
        console.warn('[OrderRollback] sold_count revert error:', e.message);
      }
    }
    order.is_inventory_restored = true;
  }

  // 2. Restore Hot Deal remaining stock (idempotent)
  if (!order.is_hot_deal_restored) {
    await restoreHotDealsForOrderItems(order.items, session);
    order.is_hot_deal_restored = true;
  }

  // 3. Restore coupons and promotions (idempotent)
  if (!order.is_coupon_restored || !order.is_promotion_restored) {
    await restorePromotionsAndCoupons(order, session);
    order.is_coupon_restored = true;
    order.is_promotion_restored = true;
  }

  // 4. Reverse loyalty points if awarded (idempotent)
  const pointsWereAwarded = order.is_points_awarded === true || String(order.payment?.status || '').toUpperCase() === 'PAID';
  if (!order.is_points_reversed && pointsWereAwarded) {
    const pointsToDeduct = Math.max(0, Number(order.points_earned || 0));
    if (pointsToDeduct > 0) {
      const user = await User.findById(order.user_id).session(session);
      if (user) {
        const balanceBefore = Number(user.lotte_points || 0);
        const actualDeduct = Math.min(balanceBefore, pointsToDeduct);
        const balanceAfter = Math.max(0, balanceBefore - actualDeduct);
        if (actualDeduct > 0) {
          await User.updateOne(
            { _id: user._id },
            { $inc: { lotte_points: -actualDeduct } },
            { session }
          );
          await LoyaltyTransaction.create([{
            user_id: order.user_id,
            type: 'adjust',
            points: -actualDeduct,
            source: trigger,
            description: reason
              ? `Thu hồi điểm (${reason}) cho đơn #${order._id}`
              : `Thu hồi điểm cho đơn #${order._id}`,
            order_id: order._id,
            balance_after: balanceAfter,
          }], { session });
          try {
            const { logSecurityEvent } = await import('../utils/auditLogger.js');
            await logSecurityEvent({
              userId: order.user_id,
              action: 'LOYALTY_POINT_REVERSAL',
              resource: 'User',
              details: {
                order_id: order._id,
                points_reversed: -actualDeduct,
                balance_before: balanceBefore,
                balance_after: balanceAfter,
                trigger,
              },
              ip,
              status: 'SUCCESS',
            });
          } catch (logErr) {
            console.error('[Audit] Failed to log loyalty reversal:', logErr.message);
          }
        }
      }
    }
    order.is_points_reversed = true;
  }
};

// ─── Normalize helper: MongoDB _id → id ───
const normalizeOrder = (order) => {
  if (!order) return null;
  const o = order.toObject ? order.toObject() : { ...order };
  o.id = o._id ? String(o._id) : o.id;
  return o;
};

const populateOrderWithUser = async (order) => {
  const o = normalizeOrder(order);
  if (o && o.user_id) {
    try {
      const user = await User.findById(o.user_id).lean();
      if (user) {
        o.user = {
          _id: user._id,
          id: String(user._id),
          username: user.username,
          full_name: user.full_name,
          email: user.email,
          phone: user.phone,
          avatar: user.avatar || null,
          avatarUrl: user.avatar || null,
          profileImage: user.avatar || null,
          image: user.avatar || null
        };
      }
    } catch (e) {
      console.error('[populateOrderWithUser] Error:', e.message);
    }
  }
  return o;
};

const populateOrdersWithUsers = async (orders) => {
  const normalized = orders.map(normalizeOrder).filter(Boolean);
  const userIds = [...new Set(normalized.map(o => o.user_id).filter(Boolean))];
  try {
    const users = await User.find({ _id: { $in: userIds } }).lean();
    const userMap = new Map(users.map(u => [String(u._id), {
      _id: u._id,
      id: String(u._id),
      username: u.username,
      full_name: u.full_name,
      email: u.email,
      phone: u.phone,
      avatar: u.avatar || null,
      avatarUrl: u.avatar || null,
      profileImage: u.avatar || null,
      image: u.avatar || null
    }]));
    for (const o of normalized) {
      if (o.user_id) {
        o.user = userMap.get(String(o.user_id)) || null;
      }
    }
  } catch (e) {
    console.error('[populateOrdersWithUsers] Error:', e.message);
  }
  return normalized;
};

const toObjectIdIfValid = (id) => {
  if (!id) return id;
  if (mongoose.Types.ObjectId.isValid(id)) return new mongoose.Types.ObjectId(id);
  return id;
};

const sanitizeAppliedPromotions = (promotions) => {
  if (!promotions) return [];
  let parsed = promotions;
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed);
    } catch (e) {
      console.warn('[OrderController] Failed to parse stringified promotions:', e.message);
      return [];
    }
  }
  if (Array.isArray(parsed)) {
    if (parsed.length === 1 && typeof parsed[0] === 'string' && parsed[0].trim().startsWith('[')) {
      try {
        parsed = JSON.parse(parsed[0]);
      } catch (e) {
        console.warn('[OrderController] Failed to parse nested stringified array:', e.message);
      }
    }
    if (Array.isArray(parsed)) {
      return parsed.map((promo) => {
        if (!promo) return null;
        let p = promo;
        if (typeof p === 'string') {
          try {
            p = JSON.parse(p);
          } catch (e) {
            return null;
          }
        }
        if (p && typeof p === 'object') {
          return {
            promotion_id: p.promotion_id || p._id || p.id || null,
            title: String(p.title || ''),
            type: String(p.type || ''),
            badge_text: String(p.badge_text || ''),
            discount_amount: Number(p.discount_amount) || 0,
            affected_items: Number(p.affected_items) || 0,
          };
        }
        return null;
      }).filter(Boolean);
    }
  }
  return [];
};

const sanitizeAppliedCoupon = (coupon) => {
  if (!coupon) return null;
  let parsed = coupon;
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed);
    } catch (e) {
      console.warn('[OrderController] Failed to parse stringified coupon:', e.message);
      return null;
    }
  }
  if (parsed && typeof parsed === 'object') {
    return {
      coupon_id: parsed.coupon_id || parsed._id || parsed.id || null,
      code: String(parsed.code || ''),
      title: String(parsed.title || ''),
      type: String(parsed.type || ''),
      discount_amount: Number(parsed.discount_amount) || 0,
    };
  }
  return null;
};


const notifyOrderStatusSafely = async ({ userId, orderId, status, note = '' }) => {
  try {
    await notifyOrderStatusChanged({ userId, orderId, status, note });
  } catch (err) {
    console.warn('[OrderNotification] notify failed:', err.message);
  }
};

const recordPromotionAndCouponUsage = async ({
  appliedPromotions = [],
  couponCode = null,
  couponApplied = null,
  productVoucherApplied = null,
  shippingVoucherApplied = null,
  userId,
  orderId,
  session,
}) => {
  // 1. Process active promotions (deduplicated by resolved _id)
  const processedPromotionIds = new Set();
  for (const promo of appliedPromotions) {
    if (!promo?.promotion_id) continue;
    const promoId = toObjectIdIfValid(promo.promotion_id);
    const promoIdKey = String(promoId);
    if (processedPromotionIds.has(promoIdKey)) continue;

    // Write lock the Promotion document
    const promotion = await Promotion.findOneAndUpdate(
      { _id: promoId },
      { $inc: { __v: 0 } },
      { session, new: true }
    );

    if (!promotion || !promotion.is_active || (promotion.status && promotion.status === 'paused')) {
      throw new Error(`Khuyến mãi ${promotion?.title || 'này'} hiện không hoạt động.`);
    }

    if (promotion.end_date && new Date() > new Date(promotion.end_date)) {
      throw new Error(`Khuyến mãi ${promotion.title} đã hết hạn.`);
    }

    const usageCount = Number(promotion.usage_count || 0);
    const limit = Number(promotion.usage_limit || promotion.total_quantity || 0);
    if (limit > 0 && usageCount >= limit) {
      throw new Error(`Khuyến mãi ${promotion.title} đã hết lượt sử dụng.`);
    }

    if (userId && promotion.usage_per_user) {
      const userUsageCount = await PromotionUsage.countDocuments({ promotion_id: promoId, user_id: userId }).session(session);
      if (userUsageCount >= Number(promotion.usage_per_user)) {
        throw new Error(`Bạn đã dùng hết lượt cho chương trình khuyến mãi ${promotion.title}`);
      }
    }

    processedPromotionIds.add(String(promotion._id));

    // Increment global counters
    promotion.usage_count = (promotion.usage_count || 0) + 1;
    promotion.claimed_count = (promotion.claimed_count || 0) + 1;
    await promotion.save({ session });

    await PromotionUsage.create([{
      promotion_id: promoId,
      user_id: userId || null,
      order_id: orderId,
      discount_amount: Number(promo.discount_amount || 0),
    }], { session });
  }

  // 2. Process Coupons (Global Coupon, Product Voucher, Shipping Voucher) — deduplicated by resolved _id
  const couponsToProcess = [couponApplied];
  if (productVoucherApplied) couponsToProcess.push(productVoucherApplied);
  if (shippingVoucherApplied) couponsToProcess.push(shippingVoucherApplied);
  const processedCouponIds = new Set();

  for (const cInfo of couponsToProcess) {
    if (!cInfo) continue;
    const voucherRefId = cInfo.id || cInfo.coupon_id || cInfo.promotion_id || null;
    if (cInfo.code || voucherRefId) {
      const query = cInfo.code ? { code: String(cInfo.code).trim().toUpperCase() } : { _id: toObjectIdIfValid(voucherRefId) };

      // Acquire exclusive write lock on Coupon
      const coupon = await Coupon.findOneAndUpdate(
        query,
        { $inc: { __v: 0 } },
        { session, new: true }
      );

      if (!coupon) {
        // Fallback: check Promotion collection for promotion-backed vouchers (productVoucherApplied / shippingVoucherApplied)
        const promoObjectId = voucherRefId ? toObjectIdIfValid(voucherRefId) : null;
        const promotion = promoObjectId
          ? await Promotion.findOneAndUpdate(
              { _id: promoObjectId },
              { $inc: { __v: 0 } },
              { session, new: true }
            )
          : null;

        if (!promotion) {
          throw new Error(`Mã giảm giá/Voucher không tồn tại.`);
        }

        const promoIdStr = String(promotion._id);
        if (processedPromotionIds.has(promoIdStr)) {
          continue;
        }
        processedPromotionIds.add(promoIdStr);

        if (!promotion.is_active || (promotion.status && promotion.status === 'paused')) {
          throw new Error(`Khuyến mãi ${promotion.title || 'này'} hiện không hoạt động.`);
        }

        if (promotion.end_date && new Date() > new Date(promotion.end_date)) {
          throw new Error(`Khuyến mãi ${promotion.title} đã hết hạn.`);
        }

        const usageCount = Number(promotion.usage_count || 0);
        const promoLimit = Number(promotion.usage_limit || promotion.total_quantity || 0);
        if (promoLimit > 0 && usageCount >= promoLimit) {
          throw new Error(`Khuyến mãi ${promotion.title} đã hết lượt sử dụng.`);
        }

        if (userId && promotion.usage_per_user) {
          const userUsageCount = await PromotionUsage.countDocuments({ promotion_id: promotion._id, user_id: userId }).session(session);
          if (userUsageCount >= Number(promotion.usage_per_user)) {
            throw new Error(`Bạn đã dùng hết lượt cho chương trình khuyến mãi ${promotion.title}`);
          }
        }

        if (userId) {
          const promoClaim = await PromotionClaim.findOne({
            promotion_id: promotion._id,
            user_id: userId,
            status: 'claimed',
          }).session(session);
          if (promoClaim) {
            promoClaim.status = 'used';
            promoClaim.used_order_id = orderId;
            await promoClaim.save({ session });
          }
        }

        promotion.usage_count = (promotion.usage_count || 0) + 1;
        promotion.claimed_count = (promotion.claimed_count || 0) + 1;
        await promotion.save({ session });

        await PromotionUsage.create([{
          promotion_id: promotion._id,
          user_id: userId || null,
          order_id: orderId,
          discount_amount: Number(cInfo.discount_amount || 0),
        }], { session });
        continue;
      }

      const couponIdStr = String(coupon._id);
      if (processedCouponIds.has(couponIdStr)) {
        continue;
      }
      processedCouponIds.add(couponIdStr);

      if (!coupon.is_active || coupon.status === 'paused') {
        throw new Error(`Mã giảm giá ${coupon.code} hiện không hoạt động.`);
      }

      if (coupon.end_date && new Date() > new Date(coupon.end_date)) {
        throw new Error(`Mã giảm giá ${coupon.code} đã hết hạn.`);
      }

      const usedCount = Number(coupon.used_count || 0);
      const limit = Number(coupon.usage_limit || coupon.total_quantity || 0);
      if (limit > 0 && usedCount >= limit) {
        throw new Error(`Mã giảm giá ${coupon.code} đã hết lượt sử dụng.`);
      }

      if (userId && coupon.usage_per_user) {
        const userUsageCount = await CouponUsage.countDocuments({ coupon_id: coupon._id, user_id: userId }).session(session);
        if (userUsageCount >= Number(coupon.usage_per_user)) {
          throw new Error(`Bạn đã dùng hết lượt sử dụng cho mã giảm giá ${coupon.code}`);
        }
      }

      // Check wallet claim state machine transition (claimed -> used)
      const claim = await CouponClaim.findOne({
        coupon_id: coupon._id,
        user_id: userId,
        status: 'claimed'
      }).session(session);

      if (coupon.claim_campaign && !claim) {
        throw new Error(`Mã giảm giá ${coupon.code} cần phải lưu vào ví trước khi sử dụng.`);
      }

      if (claim) {
        claim.status = 'used';
        claim.used_order_id = orderId;
        await claim.save({ session });
      }

      // Increment Coupon usage
      coupon.used_count = (coupon.used_count || 0) + 1;
      coupon.claimed_count = (coupon.claimed_count || 0) + 1;
      await coupon.save({ session });

      await CouponUsage.create([{
        coupon_id: coupon._id,
        user_id: userId || null,
        order_id: orderId,
        discount_amount: Number(cInfo.discount_amount || 0),
      }], { session });
    }
  }
};

export const create = async (req, res) => {
  // Always derive userId strictly from authenticated JWT (never req.body.user_id)
  const userId = req.userId;
  if (!userId) {
    return res.status(401).json({ success: false, message: 'Unauthorized: user_id is required' });
  }

  console.log('[ORDER BODY]', JSON.stringify({
    source: req.body.source || 'unknown',
    items_count: req.body.items?.length || 0,
    branch_id: req.body.branch_id,
    user_id: userId,
  }));

  const {
    branch_id,
    items: rawItems = [],
    order_address = null,
    payment_method = 'COD',
  } = req.body || {};

  // ── 0. Pre-transaction input validation ──
  if (!branch_id) {
    return res.status(400).json({ success: false, message: 'branch_id is required' });
  }
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    return res.status(400).json({ success: false, message: 'Giỏ hàng trống, không thể tạo đơn' });
  }

  const items = [];
  for (const rawItem of rawItems) {
    const bpId = rawItem?.branch_product_id;
    if (!bpId || !mongoose.Types.ObjectId.isValid(String(bpId))) {
      return res.status(400).json({ success: false, message: 'Mỗi sản phẩm phải có branch_product_id hợp lệ' });
    }
    if (!isPositiveIntInRange(rawItem?.quantity, 1, 999)) {
      return res.status(400).json({
        success: false,
        message: 'Số lượng mỗi sản phẩm phải là số nguyên từ 1 đến 999',
      });
    }
    const clientPriceVal =
      rawItem.price !== undefined && rawItem.price !== null && rawItem.price !== ''
        ? Number(rawItem.price)
        : (rawItem.unit_price !== undefined && rawItem.unit_price !== null && rawItem.unit_price !== ''
          ? Number(rawItem.unit_price)
          : undefined);
    items.push({
      ...rawItem,
      branch_product_id: bpId,
      quantity: Number(rawItem.quantity),
      client_price: Number.isFinite(clientPriceVal) ? clientPriceVal : undefined,
    });
  }

  // Acquire checkout lock for user to prevent concurrent checkout attempts
  const userLockKey = `lock:checkout_user:${userId}`;
  const lockAcquired = await acquireLock(userLockKey, 30); // 30s TTL
  if (!lockAcquired) {
    return res.status(409).json({ success: false, message: 'Yêu cầu đặt hàng của bạn đang được xử lý, vui lòng không gửi yêu cầu liên tục.' });
  }

  const idempotencyKey = req.headers['idempotency-key'];
  let idempotencyOwned = false;
  let idempotencyFinalized = false;

  if (idempotencyKey) {
    try {
      await IdempotencyKey.create({
        key: idempotencyKey,
        status: 202,
        response: { success: false, message: 'Đơn hàng đang được xử lý, vui lòng đợi.' }
      });
      idempotencyOwned = true;
    } catch (err) {
      if (err.code === 11000) {
        const existingKey = await IdempotencyKey.findOne({ key: idempotencyKey });
        if (existingKey) {
          console.log(`[OrderCreate] Idempotency match for key ${idempotencyKey}`);
          if (existingKey.status === 202) {
            await releaseLock(userLockKey);
            return res.status(409).json({ success: false, message: 'Yêu cầu đang được xử lý (Concurrent request detected).' });
          }
          await releaseLock(userLockKey);
          return res.status(existingKey.status || 200).json(existingKey.response);
        }
      }
      await releaseLock(userLockKey);
      return res.status(500).json({ success: false, message: 'Lỗi hệ thống khi kiểm tra Idempotency' });
    }
  }

  let tx = null;

  try {
    const branch_id_val = branch_id;

    // ── 1. Pre-transaction user verification, address normalization, branch lookup, & geocoding/shipping ──
    const checkoutUser = await User.findById(userId);
    if (!checkoutUser) {
      return res.status(404).json({ success: false, message: 'User not found for checkout' });
    }

    if (!checkoutUser.email || checkoutUser.email_verified !== true) {
      return res.status(403).json({
        success: false,
        code: 'EMAIL_VERIFICATION_REQUIRED',
        message: 'Vui long bo sung va xac thuc email truoc khi dat hang',
        requires_email_binding: !checkoutUser.email,
        email_verified: checkoutUser.email_verified === true,
      });
    }

    const normalizedUserPhone = normalizeVietnamPhone(checkoutUser.phone || '');
    if (!normalizedUserPhone || !isValidVietnamPhone(normalizedUserPhone)) {
      return res.status(400).json({
        success: false,
        code: 'PHONE_REQUIRED',
        message: 'Số điện thoại không hợp lệ hoặc chưa cập nhật',
      });
    }

    let orderAddress = order_address ? { ...order_address } : null;
    if (!orderAddress) {
      orderAddress = {
        receiver_name: checkoutUser.full_name || checkoutUser.username || 'Khách hàng',
        phone: normalizedUserPhone,
        full_address: checkoutUser.address || 'Default Address',
      };
    } else if (orderAddress.city && !orderAddress.full_address) {
      const parts = [orderAddress.street, orderAddress.ward, orderAddress.district, orderAddress.city].filter(Boolean);
      orderAddress.full_address = parts.join(', ');
    }

    if (!orderAddress.phone) {
      orderAddress.phone = normalizedUserPhone;
    }

    let branchName = req.body.branch_name || '';
    if (!branchName && branch_id_val) {
      try {
        let branch = null;
        const normalizedBranchId = normalizeBranchIdStr(branch_id_val);
        if (mongoose.Types.ObjectId.isValid(normalizedBranchId)) {
          branch = await Branch.findById(normalizedBranchId).lean();
        }
        if (!branch) {
          const safePattern = escapeRegex(String(branch_id_val).trim());
          branch = await Branch.findOne({ name: { $regex: safePattern, $options: 'i' } }).lean();
        }
        if (branch) branchName = branch.name;
      } catch (e) {
        console.warn('[OrderCreate] Could not resolve branch name:', e.message);
      }
    }

    // Compute shipping/geocoding BEFORE starting the MongoDB transaction so external HTTP never holds DB locks
    let shippingOverride = null;
    const addressString = orderAddress.full_address ||
      [orderAddress.street, orderAddress.ward, orderAddress.district, orderAddress.city].filter(Boolean).join(', ');
    if (branch_id_val && addressString) {
      try {
        shippingOverride = await calculateShippingDetails(branch_id_val, addressString, 0);
      } catch (shipErr) {
        console.warn('[OrderCreate] Pre-transaction shipping calculation failed, falling back:', shipErr.message);
      }
    }

    // ── 2. Start MongoDB transaction (gracefully degrades on standalone MongoDB) ──
    tx = await startOptionalTransaction();
    const session = tx.session;

    const orderId = new mongoose.Types.ObjectId();

    try {
      await inventoryService.deductInventoryForOrder(branch_id_val, items, session, orderId);
    } catch (invErr) {
      await tx.abort();
      // Write checkout failed audit log
      try {
        const { logActivity } = await import('../services/auditService.js');
        await logActivity({
          userId: userId,
          userName: checkoutUser.full_name || checkoutUser.username || 'Customer',
          action: 'CHECKOUT_FAILED',
          entity: 'order',
          entityId: null,
          details: { error: invErr.message, items: items.map(i => ({ branch_product_id: i.branch_product_id, quantity: i.quantity })) },
          ip: req.ip
        });
      } catch (logErr) {
        console.error('[Audit] Failed to log checkout failure:', logErr.message);
      }
      const statusCode = invErr.statusCode || 409;
      return res.status(statusCode).json({
        success: false,
        message: invErr.message || 'Không đủ số lượng tồn kho để đặt hàng.',
        error: invErr.message
      });
    }

    // ── 3. Snapshot non-pricing metadata (SKU, category, supplier, expiry) from BranchProduct/Product ──
    for (const item of items) {
      if (item.branch_product_id) {
        try {
          const bp = await BranchProduct.findById(item.branch_product_id).session(session).lean();
          if (bp) {
            item.product_id = bp.product_id;
            item.sku = bp.sku || item.sku || '';
            item.category_name = bp.category_name || item.category_name || '';
            item.supplier_name = bp.supplier_name || item.supplier_name || '';
            item.expiry_date = bp.expiry_date || item.expiry_date || null;

            const p = await Product.findById(bp.product_id).session(session).lean();
            if (p) {
              item.sku = item.sku || p.sku || '';
              item.category_name = item.category_name || p.category_name || '';
              item.supplier_name = item.supplier_name || p.supplier_name || '';
              item.expiry_date = item.expiry_date || p.expiry_date || null;
              item.product_name = p.name || p.product_name || '';
              item.name = item.product_name;
              item.product_image = p.thumbnail || p.image || p.product_image || '';
            }
          }
        } catch (e) { console.warn('Snapshot logic error:', e.message); }
      }
    }

    // ── 4. Build payment sub-document — NEVER trust client payment status or transaction_id ──
    let resolvedMethod = 'COD';
    const rawMethod = req.body.payment?.method || payment_method;
    if (rawMethod === 'COD') {
      resolvedMethod = 'COD';
    } else if (rawMethod === 'QR_TRANSFER') {
      resolvedMethod = 'QR_TRANSFER';
    } else if (rawMethod && mongoose.Types.ObjectId.isValid(String(rawMethod))) {
      try {
        const pm = await PaymentMethod.findById(rawMethod).session(session);
        if (pm) {
          resolvedMethod = pm.type === 'wallet' ? 'WALLET' : 'CARD';
        } else {
          resolvedMethod = 'PREPAID';
        }
      } catch (err) {
        console.warn('[OrderCreate] Failed to resolve payment method:', err.message);
        resolvedMethod = 'PREPAID';
      }
    } else if (rawMethod) {
      resolvedMethod = String(rawMethod).toUpperCase();
    }

    const payment = {
      method: resolvedMethod,
      status: 'PENDING',
      transaction_id: null,
      paid_at: null,
    };

    // 🔥 SECURITY FIX: Calculate all totals strictly server-side using pre-computed shippingOverride
    const serverPricing = await calculateCheckoutTotals({
      cartItems: items,
      branchId: branch_id_val,
      couponCode: req.body.coupon_code || (req.body.applied_coupon && req.body.applied_coupon.code) || null,
      userId: userId,
      productVoucherId: req.body.product_voucher_id || (req.body.product_voucher_applied && (req.body.product_voucher_applied._id || req.body.product_voucher_applied.id)) || null,
      shippingVoucherId: req.body.shipping_voucher_id || (req.body.shipping_voucher_applied && (req.body.shipping_voucher_applied._id || req.body.shipping_voucher_applied.id)) || null,
      address: orderAddress,
      shippingOverride,
      session: session
    });

    if (serverPricing.price_changed) {
      await tx.abort();
      return res.status(409).json({
        success: false,
        code: 'PRICE_CHANGED',
        message: 'Giá sản phẩm đã thay đổi. Vui lòng kiểm tra lại giỏ hàng và đặt hàng lại.',
        data: serverPricing
      });
    }

    const now = new Date();
    const orderData = {
      _id: orderId,
      user_id: toObjectIdIfValid(userId),
      branch_id: branch_id_val,
      branch_name: branchName,
      items: serverPricing.items,
      order_address: orderAddress,
      subtotal: serverPricing.subtotal,
      shipping_fee: serverPricing.shipping_fee,
      discount_amount: serverPricing.discount_amount,
      total_amount: serverPricing.final_total,
      coupon_code: serverPricing.coupon_applied?.code || null,
      points_earned: serverPricing.points_earned,
      payment,
      status: 'PENDING',
      note: req.body.note || '',
      tracking: {
        history: [{
          status: 'PENDING',
          note: 'Đơn hàng đã được tạo',
          by: userId,
          timestamp: now,
        }],
      },
      delivery_slot: req.body.delivery_slot || null,
      pricing_breakdown: serverPricing.breakdown,
      applied_promotions: sanitizeAppliedPromotions(serverPricing.applied_promotions),
      applied_coupon: sanitizeAppliedCoupon(serverPricing.coupon_applied),
      product_voucher_applied: serverPricing.product_voucher_applied,
      shipping_voucher_applied: serverPricing.shipping_voucher_applied,
      gift_items: serverPricing.gift_items,
      idempotency_key: idempotencyKey || null,
      distance_km: serverPricing.distance_km || 0,
      branch_coordinates: serverPricing.branch_coordinates || null,
      customer_coordinates: serverPricing.customer_coordinates || null,
      shipping_fee_rule: serverPricing.shipping_fee_rule || null,
    };

    // Order.create is an array when used with session
    const [order] = await Order.create([orderData], session ? { session } : {});

    // ── 5. Tăng sold_count sau khi đặt hàng thành công ──
    for (const item of items) {
      if (!item.branch_product_id) continue;
      const q = Number(item.quantity) || 1;
      try {
        const bp = await BranchProduct.findByIdAndUpdate(
          item.branch_product_id,
          { $inc: { sold_count: q } },
          { new: true, session }
        );
        if (bp && bp.product_id) {
          await Product.updateOne(
            { _id: bp.product_id },
            { $inc: { sold_count: q } },
            { session }
          );
        }
      } catch (e) {
        console.warn('[OrderCreate] sold_count update error for item:', item.branch_product_id, e.message);
      }
    }

    // Decrement Hot Deal remaining_quantity if the item was bought under an active Hot Deal
    for (const item of orderData.items) {
      if (item.hot_deal_id) {
        const dealId = toObjectIdIfValid(item.hot_deal_id);
        const q = Number(item.quantity) || 1;
        const hdResult = await HotDeal.updateOne(
          { _id: dealId, remaining_quantity: { $gte: q } },
          { $inc: { remaining_quantity: -q, sold_count: q } },
          { session }
        );
        if (hdResult.modifiedCount === 0) {
          throw new Error(`Sản phẩm ${item.name || item.product_name} trong chương trình Hot Deal đã hết hoặc không đủ số lượng.`);
        }
      }
    }

    await recordPromotionAndCouponUsage({
      appliedPromotions: orderData.applied_promotions,
      couponCode: orderData.coupon_code,
      couponApplied: orderData.applied_coupon,
      productVoucherApplied: orderData.product_voucher_applied,
      shippingVoucherApplied: orderData.shipping_voucher_applied,
      userId,
      orderId: order._id,
      session,
    });

    if (req.body.from_cart) {
      await Cart.updateOne(
        { user_id: userId, branch_id: branch_id_val },
        { $set: { items: [] } },
        { session }
      );
    }

    const populated = await populateOrderWithUser(order);
    const responsePayload = { success: true, data: populated, message: 'Đặt hàng thành công' };

    // Log order creation to AuditLog
    try {
      const { logActivity } = await import('../services/auditService.js');
      await logActivity({
        userId: userId,
        userName: checkoutUser.full_name || checkoutUser.username || 'Customer',
        action: 'CREATE',
        entity: 'order',
        entityId: order._id,
        details: { total_amount: orderData.total_amount },
        ip: req.ip
      });
    } catch (auditErr) {
      console.error('[Audit] Failed to log order creation:', auditErr.message);
    }

    // Save completed 201 idempotency response BOTH in replica-set transactions AND standalone MongoDB
    if (idempotencyKey) {
      await IdempotencyKey.updateOne(
        { key: idempotencyKey },
        { $set: { response: responsePayload, status: 201 } },
        session ? { session } : {}
      );
    }

    await tx.commit();
    if (idempotencyKey) {
      idempotencyFinalized = true;
    }

    const paymentMethod = String(orderData?.payment?.method || '').toUpperCase();
    if (paymentMethod === 'COD') {
      queueOrderSuccessEmail(order._id);
    }

    await notifyOrderStatusSafely({
      userId,
      orderId: String(order._id),
      status: 'PENDING',
      note: 'Đơn hàng đã được tạo thành công',
    });

    console.log('[OrderCreate] ✅ Order created:', order._id, 'branch:', branch_id_val, 'total:', orderData.total_amount);

    return res.status(201).json(responsePayload);
  } catch (err) {
    if (tx) await tx.abort();
    console.error('[OrderCreate] ❌ Error:', err.message);
    if (err.errors) console.error('[OrderCreate] Validation Errors:', err.errors);
    const statusCode = err.statusCode || 400;
    return res.status(statusCode).json({ success: false, message: err.message, errors: err.errors });
  } finally {
    // Guarantee the 202 placeholder is deleted on EVERY non-2xx return or exception
    if (idempotencyKey && idempotencyOwned && !idempotencyFinalized) {
      try {
        await IdempotencyKey.deleteOne({ key: idempotencyKey, status: 202 });
      } catch (cleanupErr) {
        console.error('[OrderCreate] Failed to clean up 202 idempotency key:', cleanupErr.message);
      }
    }
    await releaseLock(userLockKey);
  }
};

// POST /api/orders/create-from-cart
export const createFromCart = async (req, res) => {
  try {
    const userId = req.userId;
    const branchId = req.body.branch_id;
    const couponCode = req.body.coupon_code || null;

    if (!branchId) {
      return res.status(400).json({ success: false, message: 'branch_id is required' });
    }

    const cart = await Cart.findOne({ user_id: userId, branch_id: branchId });
    if (!cart || !Array.isArray(cart.items) || cart.items.length === 0) {
      return res.status(400).json({ success: false, message: 'Giỏ hàng trống, không thể tạo đơn' });
    }

    const detailedItems = [];
    for (const item of cart.items) {
      const branchProduct = await BranchProduct.findById(item.branch_product_id);
      if (!branchProduct) continue;
      const product = await Product.findById(branchProduct.product_id);
      if (!product) continue;

      detailedItems.push({
        branch_product_id: String(branchProduct._id),
        product_id: product._id,
        category_id: product.category_id,
        name: product.name,
        quantity: Number(item.quantity || 1),
        price: Number(branchProduct.price || item.unit_price || item.price || 0),
      });
    }

    if (detailedItems.length === 0) {
      return res.status(400).json({ success: false, message: 'Không tìm thấy sản phẩm hợp lệ trong giỏ hàng' });
    }

    const pricing = await calculateCheckoutTotals({
      cartItems: detailedItems,
      branchId,
      couponCode,
      userId,
      shippingFeeBase: req.body.shipping_fee_base,
    });

    const orderItems = pricing.items.map((line) => ({
      product_id: line.product_id,
      branch_product_id: line.branch_product_id,
      quantity: line.quantity,
      price: line.final_price,
      unit_price: line.original_price,
      original_price: line.original_price,
      final_price: line.final_price,
      discount_amount: line.discount_amount,
      product_name: line.name,
      product_image: line.product_image || '',
      is_gift: false,
    }));

    req.body = {
      ...req.body,
      user_id: userId,
      branch_id: branchId,
      items: orderItems,
      subtotal: pricing.original_total,
      shipping_fee: pricing.shipping_fee,
      discount_amount: pricing.discount_amount,
      total_amount: pricing.final_total,
      points_earned: pricing.points_earned,
      coupon_code: pricing.coupon_applied?.code || couponCode || null,
      pricing_breakdown: pricing.breakdown,
      applied_promotions: pricing.applied_promotions,
      applied_coupon: pricing.coupon_applied,
      gift_items: pricing.gift_items,
      promotion_discount: pricing.promotion_discount,
      coupon_discount: pricing.coupon_discount,
      item_discounts: pricing.item_discounts,
      free_shipping_applied: pricing.free_shipping_applied,
      from_cart: true,
    };

    return create(req, res);
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

const canViewOrder = (req, order) => {
  if (!order || !req.user) return false;
  if (isAdminStaffUser(req.user)) return true;

  if (isShipperUser(req.user)) {
    if (req.user.branch_id && order.branch_id) {
      if (normalizeBranchIdStr(req.user.branch_id) !== normalizeBranchIdStr(order.branch_id)) {
        return false;
      }
    }
    if (order.shipper_id && String(order.shipper_id) === String(req.userId)) {
      return true;
    }
    const statusUpper = String(order.status || '').toUpperCase();
    if (statusUpper === 'READY_FOR_PICKUP' && !order.shipper_id) {
      return true;
    }
    return false;
  }

  return String(order.user_id) === String(req.userId);
};

// GET /api/orders
export const list = async (req, res) => {
  try {
    const { page = 1, limit = 20, status, user_id, branch_id } = req.query;
    let filter = {};

    if (isAdminStaffUser(req.user)) {
      if (user_id) {
        filter.user_id = { $in: [toObjectIdIfValid(user_id), String(user_id)] };
      }
      if (branch_id && branch_id !== 'ALL') {
        filter.branch_id = { $in: buildBranchIdCandidates(branch_id) };
      }
      if (status && status !== 'ALL') {
        filter.status = String(status).toUpperCase();
      }
    } else if (isShipperUser(req.user)) {
      const andClauses = [
        {
          $or: [
            { shipper_id: { $in: [toObjectIdIfValid(req.userId), String(req.userId)] } },
            {
              status: 'READY_FOR_PICKUP',
              $or: [{ shipper_id: null }, { shipper_id: { $exists: false } }],
            },
          ],
        },
      ];

      // Enforce shipper branch boundary whenever shipper has an assigned branch_id
      if (req.user.branch_id) {
        andClauses.push({ branch_id: { $in: buildBranchIdCandidates(req.user.branch_id) } });
      } else if (branch_id && branch_id !== 'ALL') {
        andClauses.push({ branch_id: { $in: buildBranchIdCandidates(branch_id) } });
      }

      if (status && status !== 'ALL') {
        andClauses.push({ status: String(status).toUpperCase() });
      }

      filter = { $and: andClauses };
    } else {
      // Regular customer — only own orders
      filter.user_id = { $in: [toObjectIdIfValid(req.userId), String(req.userId)] };
      if (status && status !== 'ALL') {
        filter.status = String(status).toUpperCase();
      }
    }

    const p = Math.max(1, parseInt(page, 10) || 1);
    const l = Math.min(100, Math.max(1, parseInt(limit, 10) || 20));
    const total = await Order.countDocuments(filter);
    const rawData = await Order.find(filter).sort('-created_at').skip((p - 1) * l).limit(l);
    const data = await populateOrdersWithUsers(rawData);

    console.log('[OrderList] filter:', JSON.stringify(filter), 'total:', total, 'returned:', data.length);

    return res.json({ success: true, data, meta: paginateMeta(total, { page: p, limit: l }) });
  } catch (err) {
    console.error('[OrderList] Error:', err.message);
    return res.status(500).json({ success: false, message: err.message });
  }
};

// GET /api/orders/:id
export const detail = async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ success: false, message: 'ID đơn hàng không hợp lệ' });
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ success: false, message: 'Order not found' });
    if (!canViewOrder(req, order)) {
      return res.status(403).json({ success: false, message: 'Forbidden' });
    }
    const populated = await populateOrderWithUser(order);
    return res.json({ success: true, data: populated });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// PUT /api/orders/:id/cancel
export const cancel = async (req, res) => {
  let tx = null;
  let lockKey = null;
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ success: false, message: 'ID đơn hàng không hợp lệ' });

    // Shippers are never allowed to cancel customer orders
    if (isShipperUser(req.user)) {
      return res.status(403).json({ success: false, message: 'Shipper không có quyền hủy đơn hàng của khách' });
    }

    // C4: Distributed lock per order to prevent race conditions
    lockKey = `order_mutation:${req.params.id}`;
    const locked = await acquireLock(lockKey, 30);
    if (!locked) {
      return res.status(409).json({ success: false, message: 'Đơn hàng đang được xử lý bởi yêu cầu khác, vui lòng thử lại.' });
    }

    tx = await startOptionalTransaction();
    const session = tx.session;

    const order = await Order.findById(req.params.id).session(session);
    if (!order) {
      await tx.abort();
      return res.status(404).json({ success: false, message: 'Order not found' });
    }
    if (isCustomerUser(req.user) && String(order.user_id) !== String(req.userId)) {
      await tx.abort();
      return res.status(403).json({ success: false, message: 'Forbidden' });
    }
    if (!['PENDING', 'CONFIRMED'].includes(String(order.status || '').toUpperCase())) {
      await tx.abort();
      return res.status(400).json({ success: false, message: 'Không thể hủy đơn hàng ở trạng thái này' });
    }

    const cancelReason = req.body.reason || 'Hủy bởi khách hàng';
    order.status = 'CANCELLED';
    order.cancel_reason = cancelReason;
    order.tracking.history.push({ status: 'CANCELLED', note: cancelReason, by: req.userId, timestamp: new Date() });

    await rollbackOrderResources(order, session, {
      reason: cancelReason,
      ip: req.ip,
      trigger: 'order_cancel',
    });

    await order.save(session ? { session } : {});

    // Audit Log
    try {
      const { logActivity } = await import('../services/auditService.js');
      await logActivity({
        userId: req.userId,
        userName: req.user?.full_name || req.user?.username || 'Customer',
        action: 'CANCEL',
        entity: 'order',
        entityId: order._id,
        details: { reason: cancelReason },
        ip: req.ip
      });
    } catch (auditErr) {
      console.error('[Audit] Failed to log order cancellation:', auditErr.message);
    }

    await tx.commit();

    await notifyOrderStatusSafely({ userId: order.user_id, orderId: String(order._id), status: 'CANCELLED', note: cancelReason });
    const populated = await populateOrderWithUser(order);
    return res.json({ success: true, data: populated, message: 'Đã hủy đơn hàng' });
  } catch (err) {
    if (tx) await tx.abort();
    return res.status(500).json({ success: false, message: err.message });
  } finally {
    if (lockKey) await releaseLock(lockKey);
  }
};

// GET /api/orders/:id/tracking
export const tracking = async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ success: false, message: 'ID đơn hàng không hợp lệ' });
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ success: false, message: 'Order not found' });
    if (!canViewOrder(req, order)) {
      return res.status(403).json({ success: false, message: 'Forbidden' });
    }
    const trackingData = {
      ...(order.tracking?.toObject ? order.tracking.toObject() : order.tracking || {}),
      status: order.status,
      order_id: String(order._id),
    };
    return res.json({ success: true, data: trackingData });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// Production-grade valid status transitions map
const VALID_TRANSITIONS = {
  PENDING: ['CONFIRMED', 'CANCELLED'],
  CONFIRMED: ['PROCESSING', 'READY_FOR_PICKUP', 'CANCELLED'],
  PROCESSING: ['READY_FOR_PICKUP', 'OUT_FOR_DELIVERY', 'CANCELLED'],
  READY_FOR_PICKUP: ['ASSIGNED', 'OUT_FOR_DELIVERY', 'CANCELLED'],
  ASSIGNED: ['PICKED_UP', 'READY_FOR_PICKUP', 'CANCELLED'],
  PICKED_UP: ['OUT_FOR_DELIVERY', 'CANCELLED'],
  OUT_FOR_DELIVERY: ['DELIVERED', 'FAILED_DELIVERY'],
  SHIPPING: ['DELIVERED', 'FAILED_DELIVERY', 'CANCELLED'],
  FAILED_DELIVERY: ['OUT_FOR_DELIVERY', 'RETURNED', 'CANCELLED'],
  DELIVERED: ['REFUNDED'],
  RETURNED: ['REFUNDED'],
  CANCELLED: [],
  REFUNDED: [],
};

// Shipper-allowed state transitions
const SHIPPER_ALLOWED_TRANSITIONS = {
  READY_FOR_PICKUP: ['ASSIGNED'],
  ASSIGNED: ['PICKED_UP'],
  PICKED_UP: ['OUT_FOR_DELIVERY'],
  OUT_FOR_DELIVERY: ['DELIVERED', 'FAILED_DELIVERY'],
  FAILED_DELIVERY: ['OUT_FOR_DELIVERY', 'RETURNED'],
};

// PUT /api/orders/:id/status
export const updateStatus = async (req, res) => {
  let tx = null;
  let lockKey = null;
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, message: 'ID đơn hàng không hợp lệ' });
    }

    const userIsShipper = isShipperUser(req.user);
    const userIsAdminStaff = isAdminStaffUser(req.user);
    if (!userIsShipper && !userIsAdminStaff) {
      return res.status(403).json({ success: false, message: 'Forbidden' });
    }

    const { status, note, tracking_number, carrier, dispatch_branch, dispatch_branch_name, internal_note, shipper_id, failed_delivery_reason } = req.body || {};
    if (!status) return res.status(400).json({ success: false, message: 'status is required' });

    // Normalize status strings
    let normalizedStatus = String(status).trim().toUpperCase();
    if (normalizedStatus === 'SHIPPING') {
      normalizedStatus = 'OUT_FOR_DELIVERY';
    }
    if (normalizedStatus === 'COMPLETED') {
      normalizedStatus = 'DELIVERED';
    }

    // Distributed lock per order to prevent concurrent transition races
    lockKey = `order_mutation:${req.params.id}`;
    const locked = await acquireLock(lockKey, 30);
    if (!locked) {
      return res.status(409).json({ success: false, message: 'Đơn hàng đang được xử lý bởi yêu cầu khác, vui lòng thử lại.' });
    }

    tx = await startOptionalTransaction();
    const session = tx.session;

    let order = await Order.findById(req.params.id).session(session);
    if (!order) {
      await tx.abort();
      return res.status(404).json({ success: false, message: 'Order not found' });
    }

    const currentStatus = String(order.status || 'PENDING').toUpperCase();

    // Reject same-status resubmission (no duplicate history/spam)
    if (currentStatus === normalizedStatus) {
      await tx.abort();
      return res.status(400).json({
        success: false,
        message: `Đơn hàng đã ở trạng thái "${currentStatus}"`,
      });
    }

    // Check transition validity
    const allowed = VALID_TRANSITIONS[currentStatus] || [];
    if (!allowed.includes(normalizedStatus)) {
      await tx.abort();
      return res.status(400).json({
        success: false,
        message: `Không thể chuyển từ "${currentStatus}" sang "${normalizedStatus}". Trạng thái hợp lệ: ${allowed.join(', ') || 'không có'}`,
      });
    }

    const oldStatus = order.status;
    const now = new Date();
    const failReason = String(failed_delivery_reason || note || internal_note || '').trim();

    // Require non-empty reason (>= 5 chars) when marking FAILED_DELIVERY
    if (normalizedStatus === 'FAILED_DELIVERY') {
      if (failReason.length < 5) {
        await tx.abort();
        return res.status(400).json({
          success: false,
          message: 'Vui lòng cung cấp lý do giao hàng thất bại (tối thiểu 5 ký tự).',
        });
      }
    }

    // Build history entry up front
    const historyEntry = {
      status: normalizedStatus,
      note: failReason || note || internal_note || '',
      by: req.userId,
      timestamp: now,
      meta: null,
    };

    let atomicClaimed = false;

    // ── Role Authorization & Shipper Workflow Rules ──
    if (userIsShipper) {
      // Enforce shipper branch boundary
      if (req.user.branch_id && order.branch_id) {
        if (normalizeBranchIdStr(req.user.branch_id) !== normalizeBranchIdStr(order.branch_id)) {
          await tx.abort();
          return res.status(403).json({
            success: false,
            message: 'Bạn không có quyền thao tác đơn hàng thuộc chi nhánh khác.',
          });
        }
      }

      const shipperAllowedNext = SHIPPER_ALLOWED_TRANSITIONS[currentStatus] || [];
      if (!shipperAllowedNext.includes(normalizedStatus)) {
        await tx.abort();
        return res.status(403).json({
          success: false,
          message: `Shipper không có quyền chuyển đơn từ "${currentStatus}" sang "${normalizedStatus}".`,
        });
      }

      if (currentStatus === 'READY_FOR_PICKUP' && normalizedStatus === 'ASSIGNED') {
        // Atomic claim: guarantees two concurrent shippers can NEVER both claim the same order
        if (!historyEntry.note) historyEntry.note = 'Shipper đã nhận đơn giao hàng';
        const claimedOrder = await Order.findOneAndUpdate(
          {
            _id: order._id,
            status: 'READY_FOR_PICKUP',
            $or: [{ shipper_id: null }, { shipper_id: { $exists: false } }],
          },
          {
            $set: {
              shipper_id: req.userId,
              status: 'ASSIGNED',
              assigned_at: now,
            },
            $push: {
              'tracking.history': historyEntry,
            },
          },
          { new: true, session }
        );

        if (!claimedOrder) {
          await tx.abort();
          return res.status(409).json({
            success: false,
            message: 'Đơn hàng đã được shipper khác nhận hoặc không còn ở trạng thái sẵn sàng lấy hàng.',
          });
        }

        order = claimedOrder;
        atomicClaimed = true;
      } else {
        // All subsequent shipper transitions require the order to be assigned to THIS shipper
        if (!order.shipper_id || String(order.shipper_id) !== String(req.userId)) {
          await tx.abort();
          return res.status(403).json({
            success: false,
            message: 'Đơn hàng chưa được phân công cho bạn hoặc thuộc về shipper khác.',
          });
        }

        if (normalizedStatus === 'PICKED_UP') order.pickup_at = now;
      }
    } else {
      // Admin / Manager / Staff workflow rules
      if (normalizedStatus === 'REFUNDED') {
        await tx.abort();
        return res.status(400).json({
          success: false,
          message: 'Vui lòng sử dụng API hoàn tiền (POST /api/orders/:id/refund) để chuyển đơn sang REFUNDED.',
        });
      }

      // Reserve internal shipper physical steps when an internal shipper is assigned
      if (normalizedStatus === 'PICKED_UP') {
        await tx.abort();
        return res.status(403).json({
          success: false,
          message: 'Chỉ Shipper được phân công mới có quyền xác nhận đã lấy hàng (PICKED_UP).',
        });
      }

      if (['DELIVERED', 'FAILED_DELIVERY'].includes(normalizedStatus) && order.shipper_id) {
        await tx.abort();
        return res.status(403).json({
          success: false,
          message: 'Đơn hàng đã phân công shipper nội bộ; chỉ Shipper phụ trách mới được cập nhật kết quả giao hàng.',
        });
      }

      // Admin assigning a shipper explicitly
      if (shipper_id) {
        if (!mongoose.Types.ObjectId.isValid(String(shipper_id))) {
          await tx.abort();
          return res.status(400).json({ success: false, message: 'shipper_id không hợp lệ' });
        }
        const targetShipper = await User.findById(shipper_id).session(session);
        if (!targetShipper || targetShipper.is_active === false) {
          await tx.abort();
          return res.status(400).json({ success: false, message: 'Tài khoản shipper không tồn tại hoặc đã bị vô hiệu hóa' });
        }
        if (!isShipperUser(targetShipper)) {
          await tx.abort();
          return res.status(400).json({ success: false, message: 'Người dùng được chọn không có vai trò Shipper' });
        }
        if (targetShipper.branch_id && order.branch_id) {
          if (normalizeBranchIdStr(targetShipper.branch_id) !== normalizeBranchIdStr(order.branch_id)) {
            await tx.abort();
            return res.status(400).json({ success: false, message: 'Shipper được chọn không thuộc chi nhánh của đơn hàng' });
          }
        }
        order.shipper_id = targetShipper._id;
        order.assigned_at = now;
      }

      // Admin assigning to ASSIGNED must have a valid shipper_id
      if (normalizedStatus === 'ASSIGNED' && !order.shipper_id) {
        await tx.abort();
        return res.status(400).json({ success: false, message: 'Vui lòng chỉ định shipper_id hợp lệ khi chuyển sang ASSIGNED' });
      }

      // Admin releasing an assigned order back to the pool
      if (currentStatus === 'ASSIGNED' && normalizedStatus === 'READY_FOR_PICKUP') {
        order.shipper_id = null;
        order.assigned_at = null;
      }

      // Admin 3rd-party carrier dispatch to OUT_FOR_DELIVERY
      if (normalizedStatus === 'OUT_FOR_DELIVERY') {
        const effectiveTracking = (tracking_number && String(tracking_number).trim()) || order.tracking?.tracking_number;
        const effectiveDispatch = dispatch_branch || dispatch_branch_name || order.tracking?.dispatch_branch || order.tracking?.dispatch_branch_name;

        if (!effectiveTracking) {
          await tx.abort();
          return res.status(400).json({ success: false, message: 'Mã vận đơn (tracking_number) là bắt buộc khi chuyển sang trạng thái Đang giao hàng' });
        }
        if (!effectiveDispatch) {
          await tx.abort();
          return res.status(400).json({ success: false, message: 'Kho xuất hàng (dispatch_branch) là bắt buộc khi chuyển sang trạng thái Đang giao hàng' });
        }

        if (tracking_number) order.tracking.tracking_number = String(tracking_number).trim();
        if (carrier) order.tracking.carrier = String(carrier).trim();
        if (dispatch_branch !== undefined) order.tracking.dispatch_branch = dispatch_branch || null;
        if (dispatch_branch_name !== undefined) order.tracking.dispatch_branch_name = dispatch_branch_name || null;
      }
    }

    if (!atomicClaimed) {
      // ── Handle FAILED_DELIVERY fields ──
      if (normalizedStatus === 'FAILED_DELIVERY') {
        order.delivery_attempts = Number(order.delivery_attempts || 0) + 1;
        order.failed_delivery_reason = failReason;
      }

      // ── Handle DELIVERED: payment verification, COD collection, & atomic loyalty award ──
      if (normalizedStatus === 'DELIVERED') {
        const paymentMethod = String(order.payment?.method || 'COD').toUpperCase();
        const paymentStatus = String(order.payment?.status || 'PENDING').toUpperCase();

        if (paymentMethod !== 'COD' && paymentStatus !== 'PAID') {
          await tx.abort();
          return res.status(400).json({
            success: false,
            message: 'Đơn hàng thanh toán trực tuyến chưa được thanh toán',
          });
        }

        order.delivered_at = now;

        if (paymentMethod === 'COD') {
          order.payment_status = 'PAID';
          order.payment.status = 'PAID';
          order.payment.paid_at = now;
          order.cod_collected_amount = Number(order.total_amount || 0);
          order.cod_collected_at = now;

          if (!order.is_points_awarded) {
            const basePoints = Math.max(0, Math.floor(Number(order.total_amount || 0) / 10000));
            const multiplier = Math.max(1, Number(order.points_multiplier || 1));
            const pointsToAward = Math.max(0, Math.floor(basePoints * multiplier));
            order.points_earned = pointsToAward;
            order.is_points_awarded = true;
            if (pointsToAward > 0) {
              const updatedUser = await User.findOneAndUpdate(
                { _id: order.user_id },
                { $inc: { lotte_points: pointsToAward } },
                { new: true, session }
              );
              if (updatedUser) {
                const pts = Number(updatedUser.lotte_points || 0);
                const nextTier = pts >= 15000 ? 'Kim Cương' : pts >= 5000 ? 'Vàng' : pts >= 1500 ? 'Bạc' : 'Đồng';
                if (updatedUser.membership_level !== nextTier) {
                  await User.updateOne({ _id: updatedUser._id }, { $set: { membership_level: nextTier } }, { session });
                }
              }
              await LoyaltyTransaction.create([{
                user_id: order.user_id,
                type: 'earn',
                points: pointsToAward,
                source: 'order_delivered_cod',
                description: `Tích điểm hoàn thành đơn hàng COD #${order._id}`,
                order_id: order._id,
                balance_after: Number(updatedUser?.lotte_points ?? pointsToAward),
              }], { session });
            }
          }
        }
      }

      // ── Handle CANCELLED or RETURNED: shared idempotent resource rollback ──
      if (normalizedStatus === 'CANCELLED' || normalizedStatus === 'RETURNED') {
        if (normalizedStatus === 'CANCELLED' && !order.cancel_reason) {
          order.cancel_reason = failReason || 'Hủy bởi quản trị viên';
        }
        await rollbackOrderResources(order, session, {
          reason: failReason || `Chuyển trạng thái sang ${normalizedStatus}`,
          ip: req.ip,
          trigger: normalizedStatus === 'RETURNED' ? 'order_returned' : 'order_cancel',
        });
      }

      order.status = normalizedStatus;

      if (normalizedStatus === 'OUT_FOR_DELIVERY' && order.tracking?.tracking_number) {
        historyEntry.meta = {
          tracking_number: order.tracking.tracking_number,
          carrier: order.tracking.carrier || null,
          dispatch_branch: order.tracking.dispatch_branch || null,
          dispatch_branch_name: order.tracking.dispatch_branch_name || null,
        };
        if (!historyEntry.note) {
          const parts = [`Xuất kho: ${order.tracking.dispatch_branch_name || 'N/A'}`];
          if (order.tracking.carrier) parts.push(`Vận chuyển: ${order.tracking.carrier}`);
          parts.push(`Mã vận đơn: ${order.tracking.tracking_number}`);
          historyEntry.note = parts.join(' • ');
        }
      }

      order.tracking.history.push(historyEntry);
      await order.save(session ? { session } : {});
    }

    // Write Audit Log
    try {
      const { logActivity } = await import('../services/auditService.js');
      await logActivity({
        userId: req.userId,
        userName: req.user?.full_name || req.user?.username || 'Staff',
        action: 'STATUS_CHANGE',
        entity: 'order',
        entityId: order._id,
        details: { from_status: oldStatus, to_status: normalizedStatus, note: historyEntry.note || '' },
        ip: req.ip
      });
    } catch (auditErr) {
      console.error('[Audit] Failed to log order status update:', auditErr.message);
    }

    await tx.commit();

    await notifyOrderStatusSafely({
      userId: order.user_id,
      orderId: String(order._id),
      status: normalizedStatus,
      note: historyEntry.note || '',
    });

    const populated = await populateOrderWithUser(order);
    return res.json({ success: true, data: populated, message: 'Cập nhật trạng thái thành công' });
  } catch (err) {
    if (tx) await tx.abort();
    return res.status(500).json({ success: false, message: err.message });
  } finally {
    if (lockKey) await releaseLock(lockKey);
  }
};

// PUT /api/orders/:id/tracking-number (admin)
export const assignTracking = async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ success: false, message: 'ID đơn hàng không hợp lệ' });
    const { tracking_number, carrier, estimated_delivery } = req.body;
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ success: false, message: 'Order not found' });
    order.tracking.tracking_number = tracking_number;
    order.tracking.carrier = carrier || order.tracking.carrier;
    if (estimated_delivery) order.tracking.estimated_delivery = estimated_delivery;
    await order.save();
    const populated = await populateOrderWithUser(order);
    return res.json({ success: true, data: populated, message: 'Đã gán mã vận đơn' });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// POST /api/orders/:id/refund (admin)
export const refund = async (req, res) => {
  let tx = null;
  let lockKey = null;
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ success: false, message: 'ID đơn hàng không hợp lệ' });

    // C4: Distributed lock per order
    lockKey = `order_mutation:${req.params.id}`;
    const locked = await acquireLock(lockKey, 30);
    if (!locked) {
      return res.status(409).json({ success: false, message: 'Đơn hàng đang được xử lý bởi yêu cầu khác, vui lòng thử lại.' });
    }

    tx = await startOptionalTransaction();
    const session = tx.session;

    const order = await Order.findById(req.params.id).session(session);
    if (!order) {
      await tx.abort();
      return res.status(404).json({ success: false, message: 'Order not found' });
    }

    const allowedRefundStatuses = ['DELIVERED', 'RETURNED', 'CANCELLED'];
    if (!allowedRefundStatuses.includes(String(order.status || '').toUpperCase())) {
      await tx.abort();
      return res.status(400).json({ success: false, message: `Không thể hoàn tiền đơn hàng ở trạng thái ${order.status}` });
    }

    const oldStatus = order.status;
    const wasPaid = String(order.payment?.status || '').toUpperCase() === 'PAID';
    const remainingRefundable = Math.max(0, Number(order.total_amount || 0) - Number(order.refunded_amount || 0));

    let requestedRefundAmount = remainingRefundable;
    if (req.body.amount !== undefined && req.body.amount !== null && req.body.amount !== '') {
      const parsedAmount = Number(req.body.amount);
      if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
        await tx.abort();
        return res.status(400).json({ success: false, message: 'Số tiền hoàn không hợp lệ' });
      }
      requestedRefundAmount = Math.min(remainingRefundable, parsedAmount);
    }

    let walletRefundedAmount = 0;

    // 1. Shared idempotent rollback (inventory, sold_count, hot deals, promotions/coupons, loyalty points)
    await rollbackOrderResources(order, session, {
      reason: req.body.reason || 'Hoàn tiền đơn hàng',
      ip: req.ip,
      trigger: 'order_refund',
    });

    // 2. Wallet refund ONLY if order was actually PAID (never mint wallet money on unpaid COD orders)
    if (wasPaid && !order.is_wallet_refunded && requestedRefundAmount > 0) {
      await User.findOneAndUpdate(
        { _id: order.user_id },
        { $inc: { wallet_balance: requestedRefundAmount } },
        { new: true, session }
      );
      walletRefundedAmount = requestedRefundAmount;
      order.refunded_amount = Number(order.refunded_amount || 0) + requestedRefundAmount;
      if (order.refunded_amount >= Number(order.total_amount || 0)) {
        order.is_wallet_refunded = true;
      }
      order.payment.status = 'REFUNDED';
    }

    order.status = 'REFUNDED';
    order.tracking.history.push({
      status: 'REFUNDED',
      note: req.body.reason || (wasPaid ? `Hoàn tiền ${walletRefundedAmount.toLocaleString('vi-VN')}đ` : 'Đóng đơn (chưa thanh toán, không hoàn ví)'),
      by: req.userId,
      timestamp: new Date(),
    });

    await order.save(session ? { session } : {});

    // Audit Log
    try {
      const { logActivity } = await import('../services/auditService.js');
      await logActivity({
        userId: req.userId,
        userName: req.user?.full_name || req.user?.username || 'Admin',
        action: 'REFUND',
        entity: 'order',
        entityId: order._id,
        details: {
          from_status: oldStatus,
          reason: req.body.reason || 'Hoàn tiền',
          was_paid: wasPaid,
          total_refunded: walletRefundedAmount,
          cumulative_refunded: order.refunded_amount,
        },
        ip: req.ip,
      });
    } catch (auditErr) {
      console.error('[Audit] Failed to log order refund:', auditErr.message);
    }

    await tx.commit();

    await notifyOrderStatusSafely({
      userId: order.user_id,
      orderId: String(order._id),
      status: 'REFUNDED',
      note: req.body.reason || 'Đã hoàn tiền đơn hàng',
    });
    const populated = await populateOrderWithUser(order);
    return res.json({
      success: true,
      data: populated,
      message: wasPaid ? 'Đã hoàn tiền và nhập lại kho' : 'Đã đóng đơn và nhập lại kho (đơn chưa thanh toán nên không cộng ví)',
    });
  } catch (err) {
    if (tx) await tx.abort();
    return res.status(500).json({ success: false, message: err.message });
  } finally {
    if (lockKey) await releaseLock(lockKey);
  }
};

// POST /api/orders/:id/reorder
export const reorder = async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ success: false, message: 'ID đơn hàng không hợp lệ' });
    if (isShipperUser(req.user)) {
      return res.status(403).json({ success: false, message: 'Shipper không có quyền mua lại đơn hàng của khách' });
    }

    const original = await Order.findById(req.params.id);
    if (!original) return res.status(404).json({ success: false, message: 'Order not found' });
    if (isCustomerUser(req.user) && String(original.user_id) !== String(req.userId)) {
      return res.status(403).json({ success: false, message: 'Forbidden' });
    }

    const targetUserId = (isAdminStaffUser(req.user) && req.body?.user_id) ? req.body.user_id : req.userId;
    const branchId = String(original.branch_id || '');
    if (!branchId) {
      return res.status(400).json({ success: false, message: 'Đơn gốc thiếu thông tin chi nhánh' });
    }

    let cart = await Cart.findOne({ user_id: targetUserId, branch_id: branchId });
    if (!cart) {
      cart = await Cart.create({ user_id: targetUserId, branch_id: branchId, items: [] });
    }

    const unavailableItems = [];
    const repricedItems = [];
    const adjustedItems = [];
    const addedItems = [];

    for (const item of original.items || []) {
      const requestedQty = Math.max(1, Number(item.quantity || 1));
      const oldPrice = Number(item.final_price || item.unit_price || item.price || 0);

      let branchProduct = null;
      const rawBranchProductId = item.branch_product_id ? String(item.branch_product_id) : '';

      if (rawBranchProductId && mongoose.Types.ObjectId.isValid(rawBranchProductId)) {
        branchProduct = await BranchProduct.findById(rawBranchProductId);
      }

      if (!branchProduct && item.product_id) {
        branchProduct = await BranchProduct.findOne({
          branch_id: original.branch_id,
          product_id: item.product_id,
          is_available: true,
        }).sort('-stock -updated_at');
      }

      if (!branchProduct) {
        unavailableItems.push({
          product_id: item.product_id || null,
          branch_product_id: item.branch_product_id || null,
          product_name: item.product_name || 'Sản phẩm',
          requested_qty: requestedQty,
          reason: 'Sản phẩm không còn kinh doanh tại chi nhánh này',
        });
        continue;
      }

      if (branchProduct.is_available === false || Number(branchProduct.stock || 0) <= 0) {
        unavailableItems.push({
          product_id: branchProduct.product_id || null,
          branch_product_id: branchProduct._id,
          product_name: item.product_name || 'Sản phẩm',
          requested_qty: requestedQty,
          reason: 'Sản phẩm đang hết hàng',
        });
        continue;
      }

      const maxPurchaseLimit = Number(branchProduct.max_purchase_limit || 0);
      const stockAvailable = Number(branchProduct.stock || 0);

      let addQty = Math.min(requestedQty, stockAvailable);
      if (maxPurchaseLimit > 0) {
        addQty = Math.min(addQty, maxPurchaseLimit);
      }

      if (addQty <= 0) {
        unavailableItems.push({
          product_id: branchProduct.product_id || null,
          branch_product_id: branchProduct._id,
          product_name: item.product_name || 'Sản phẩm',
          requested_qty: requestedQty,
          reason: 'Vượt quá giới hạn mua hiện tại',
        });
        continue;
      }

      const newPrice = Number(branchProduct.price || 0);
      if (newPrice !== oldPrice) {
        repricedItems.push({
          product_id: branchProduct.product_id || null,
          branch_product_id: branchProduct._id,
          product_name: item.product_name || 'Sản phẩm',
          old_price: oldPrice,
          new_price: newPrice,
        });
      }

      if (addQty < requestedQty) {
        adjustedItems.push({
          product_id: branchProduct.product_id || null,
          branch_product_id: branchProduct._id,
          product_name: item.product_name || 'Sản phẩm',
          requested_qty: requestedQty,
          accepted_qty: addQty,
          reason: maxPurchaseLimit > 0 && addQty === maxPurchaseLimit
            ? 'Giới hạn mua mỗi sản phẩm đã thay đổi'
            : 'Số lượng tồn kho hiện tại không đủ',
        });
      }

      const existingIdx = cart.items.findIndex((line) => String(line.branch_product_id) === String(branchProduct._id));
      if (existingIdx >= 0) {
        const currentQty = Number(cart.items[existingIdx].quantity || 0);
        let mergedQty = currentQty + addQty;
        mergedQty = Math.min(mergedQty, stockAvailable);
        if (maxPurchaseLimit > 0) {
          mergedQty = Math.min(mergedQty, maxPurchaseLimit);
        }

        const realAdded = Math.max(0, mergedQty - currentQty);
        if (realAdded <= 0) {
          adjustedItems.push({
            product_id: branchProduct.product_id || null,
            branch_product_id: branchProduct._id,
            product_name: item.product_name || 'Sản phẩm',
            requested_qty: requestedQty,
            accepted_qty: 0,
            reason: 'Giỏ hàng đã đạt mức tối đa cho sản phẩm này',
          });
          continue;
        }

        cart.items[existingIdx].quantity = mergedQty;
        cart.items[existingIdx].price = newPrice;
        cart.items[existingIdx].unit_price = newPrice;
        cart.items[existingIdx].product_name = item.product_name || cart.items[existingIdx].product_name || '';
        cart.items[existingIdx].product_image = item.product_image || cart.items[existingIdx].product_image || '';

        if (realAdded < addQty) {
          adjustedItems.push({
            product_id: branchProduct.product_id || null,
            branch_product_id: branchProduct._id,
            product_name: item.product_name || 'Sản phẩm',
            requested_qty: requestedQty,
            accepted_qty: realAdded,
            reason: 'Số lượng thực thêm vào giỏ bị điều chỉnh theo tồn kho/giới hạn',
          });
        }

        addedItems.push({
          product_id: branchProduct.product_id || null,
          branch_product_id: branchProduct._id,
          product_name: item.product_name || 'Sản phẩm',
          added_qty: realAdded,
          price: newPrice,
        });
      } else {
        cart.items.push({
          branch_product_id: branchProduct._id,
          quantity: addQty,
          price: newPrice,
          unit_price: newPrice,
          product_name: item.product_name || '',
          product_image: item.product_image || '',
        });

        addedItems.push({
          product_id: branchProduct.product_id || null,
          branch_product_id: branchProduct._id,
          product_name: item.product_name || 'Sản phẩm',
          added_qty: addQty,
          price: newPrice,
        });
      }
    }

    await cart.save();

    const totalAddedQty = addedItems.reduce((sum, item) => sum + Number(item.added_qty || 0), 0);
    return res.json({
      success: true,
      data: {
        order_id: String(original._id),
        branch_id: branchId,
        cart_id: String(cart._id),
        added_count: totalAddedQty,
        added_items: addedItems,
        unavailable_items: unavailableItems,
        repriced_items: repricedItems,
        adjusted_items: adjustedItems,
      },
      message: totalAddedQty > 0
        ? 'Đã thêm các sản phẩm khả dụng vào giỏ hàng'
        : 'Không có sản phẩm nào khả dụng để mua lại',
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// GET /api/orders/:id/invoice
export const getInvoice = async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ success: false, message: 'ID đơn hàng không hợp lệ' });
    if (isShipperUser(req.user)) {
      return res.status(403).json({ success: false, message: 'Shipper không có quyền tải hóa đơn của khách hàng' });
    }
    const order = await Order.findById(req.params.id);
    if (!order) return res.status(404).json({ success: false, message: 'Order not found' });
    if (isCustomerUser(req.user) && String(order.user_id) !== String(req.userId)) {
      return res.status(403).json({ success: false, message: 'Forbidden' });
    }
    const populated = await populateOrderWithUser(order);
    return res.json({ success: true, data: { order: populated, invoice_number: `INV-${order._id}`, issued_at: new Date().toISOString() } });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};
