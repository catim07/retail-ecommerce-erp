import mongoose from 'mongoose';
import ReturnRequest from '../models/ReturnRequest.js';
import Order from '../models/Order.js';
import BranchProduct from '../models/BranchProduct.js';
import Product from '../models/Product.js';
import { createUserNotification } from '../services/userNotificationService.js';
import inventoryService from '../services/inventoryService.js';
import { acquireLock, releaseLock } from '../services/redisService.js';

const toComparableId = (value) => String(value || '');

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

const isPositiveInteger = (value) =>
  typeof value !== 'boolean' &&
  value !== null &&
  value !== undefined &&
  value !== '' &&
  Number.isInteger(Number(value)) &&
  Number(value) >= 1;

const resolveUserId = (req) => {
  if (isAdminStaffUser(req.user)) {
    return req.query.user_id || req.body.user_id || req.params.userId || req.userId;
  }
  return req.userId;
};

const canAccessReturnRequest = (req, doc) => {
  if (!doc || !req.user) return false;
  if (isShipperUser(req.user)) return false;
  if (isAdminStaffUser(req.user)) return true;
  return toComparableId(doc.user_id) === toComparableId(req.userId);
};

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

const normalize = (doc) => {
  if (!doc) return null;
  const obj = doc.toObject ? doc.toObject() : { ...doc };
  obj.id = String(obj._id || obj.id);
  return obj;
};

const getLineKey = (line) => {
  if (line?.branch_product_id) return `bp:${toComparableId(line.branch_product_id)}`;
  if (line?.product_id) return `p:${toComparableId(line.product_id)}`;
  return '';
};

const ACTIVE_RETURN_STATUSES = ['pending', 'approved', 'picked_up', 'refunded', 'closed'];

const ALLOWED_RETURN_STATUSES = new Set([
  'pending',
  'approved',
  'rejected',
  'picked_up',
  'refunded',
  'closed',
  'cancelled',
]);

export const list = async (req, res) => {
  try {
    if (isShipperUser(req.user)) {
      return res.status(403).json({ success: false, message: 'Shipper không có quyền xem yêu cầu đổi trả' });
    }

    const filter = {};
    if (isAdminStaffUser(req.user)) {
      if (req.query.user_id) {
        filter.$or = [{ user_id: req.query.user_id }, { user_id: String(req.query.user_id) }];
      }
    } else {
      filter.$or = [{ user_id: req.userId }, { user_id: String(req.userId) }];
    }

    if (req.query.status) filter.status = String(req.query.status);
    if (req.query.order_id) filter.order_id = req.query.order_id;

    const data = await ReturnRequest.find(filter).sort('-created_at').limit(200);
    return res.json({ success: true, data: data.map(normalize) });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

export const detail = async (req, res) => {
  try {
    if (isShipperUser(req.user)) {
      return res.status(403).json({ success: false, message: 'Shipper không có quyền xem yêu cầu đổi trả' });
    }
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, message: 'ID yêu cầu đổi trả không hợp lệ' });
    }
    const doc = await ReturnRequest.findById(req.params.id);
    if (!doc) {
      return res.status(404).json({ success: false, message: 'Return request not found' });
    }

    if (!canAccessReturnRequest(req, doc)) {
      return res.status(403).json({ success: false, message: 'Forbidden' });
    }

    return res.json({ success: true, data: normalize(doc) });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

export const create = async (req, res) => {
  try {
    if (isShipperUser(req.user)) {
      return res.status(403).json({ success: false, message: 'Shipper không có quyền tạo yêu cầu đổi trả' });
    }

    const userId = resolveUserId(req);
    const { order_id: orderId, reason, description = '', refund_method = 'original_payment', contact_phone = '', evidence_images = [], items = [] } = req.body || {};

    if (!orderId || !mongoose.isValidObjectId(String(orderId))) {
      return res.status(400).json({ success: false, message: 'order_id hợp lệ là bắt buộc' });
    }

    if (!reason || !String(reason).trim()) {
      return res.status(400).json({ success: false, message: 'reason is required' });
    }

    const order = await Order.findById(orderId);
    if (!order) {
      return res.status(404).json({ success: false, message: 'Order not found' });
    }

    if (!isAdminStaffUser(req.user) && toComparableId(order.user_id) !== toComparableId(req.userId)) {
      return res.status(403).json({ success: false, message: 'Forbidden' });
    }

    // Strictly require order status === 'DELIVERED' (block REFUNDED, RETURNED, PENDING, CANCELLED, etc.)
    const orderStatusUpper = String(order.status || '').toUpperCase();
    if (orderStatusUpper !== 'DELIVERED') {
      return res.status(400).json({
        success: false,
        message: 'Chỉ có thể tạo yêu cầu đổi trả cho đơn hàng ở trạng thái Đã giao (DELIVERED)',
      });
    }

    // Check remaining refundable amount
    const remainingRefundable = Math.max(0, Number(order.total_amount || 0) - Number(order.refunded_amount || 0));

    // Fetch ALL existing active/completed ReturnRequests for this order to prevent over-returning
    const existingReturns = await ReturnRequest.find({
      order_id: { $in: [order._id, String(order._id)] },
      status: { $in: ACTIVE_RETURN_STATUSES },
    }).lean();

    const hasOpenReturn = existingReturns.some((r) => ['pending', 'approved', 'picked_up'].includes(String(r.status || '').toLowerCase()));
    if (hasOpenReturn) {
      return res.status(409).json({ success: false, message: 'Đơn hàng này đã có yêu cầu đổi trả đang xử lý' });
    }

    // Sum already-requested/refunded quantities per item across all prior return requests
    const alreadyReturnedQtyMap = new Map();
    for (const prev of existingReturns) {
      for (const prevItem of prev.items || []) {
        const key = getLineKey(prevItem);
        if (!key) continue;
        alreadyReturnedQtyMap.set(key, (alreadyReturnedQtyMap.get(key) || 0) + Number(prevItem.quantity || 0));
      }
    }

    const orderItems = Array.isArray(order.items) ? order.items.filter((l) => !l.is_gift) : [];
    const orderQtyByKey = new Map();
    const orderLineByKey = new Map();
    for (const line of orderItems) {
      const key = getLineKey(line);
      if (!key) continue;
      orderQtyByKey.set(key, (orderQtyByKey.get(key) || 0) + Number(line.quantity || 0));
      if (!orderLineByKey.has(key)) {
        orderLineByKey.set(key, line);
      }
    }

    const normalizedItems = [];

    if (Array.isArray(items) && items.length > 0) {
      // Aggregate requested items by matched order line key (blocks split-line quantity bypass)
      const requestedMap = new Map();
      for (const picked of items) {
        if (!isPositiveInteger(picked?.quantity)) {
          return res.status(400).json({ success: false, message: 'Số lượng sản phẩm đổi trả phải là số nguyên dương' });
        }

        const matched = orderItems.find((line) => {
          const sameBranchProduct = picked.branch_product_id && toComparableId(line.branch_product_id) === toComparableId(picked.branch_product_id);
          const sameProduct = picked.product_id && toComparableId(line.product_id) === toComparableId(picked.product_id);
          return sameBranchProduct || sameProduct;
        });

        if (!matched) {
          return res.status(400).json({ success: false, message: 'Sản phẩm yêu cầu đổi trả không thuộc đơn hàng này' });
        }

        const key = getLineKey(matched);
        const qty = Number(picked.quantity);
        const existingEntry = requestedMap.get(key);
        if (existingEntry) {
          existingEntry.quantity += qty;
        } else {
          requestedMap.set(key, {
            matched,
            quantity: qty,
            reason_detail: String(picked.reason_detail || ''),
          });
        }
      }

      for (const [key, entry] of requestedMap.entries()) {
        const orderedQty = orderQtyByKey.get(key) || 0;
        const alreadyReturnedQty = alreadyReturnedQtyMap.get(key) || 0;
        const remainingReturnableQty = Math.max(0, orderedQty - alreadyReturnedQty);

        if (entry.quantity > remainingReturnableQty) {
          return res.status(400).json({
            success: false,
            message: `Số lượng đổi trả vượt quá số lượng còn lại có thể đổi trả cho "${entry.matched.product_name || 'sản phẩm'}" (yêu cầu: ${entry.quantity}, còn lại: ${remainingReturnableQty})`,
          });
        }

        normalizedItems.push({
          product_id: entry.matched.product_id || null,
          branch_product_id: entry.matched.branch_product_id || null,
          product_name: entry.matched.product_name || '',
          product_image: entry.matched.product_image || '',
          quantity: entry.quantity,
          price: Number(entry.matched.final_price ?? entry.matched.unit_price ?? entry.matched.price ?? 0),
          reason_detail: entry.reason_detail,
        });
      }
    } else {
      // Return all remaining returnable items
      for (const [key, matched] of orderLineByKey.entries()) {
        const orderedQty = orderQtyByKey.get(key) || 0;
        const alreadyReturnedQty = alreadyReturnedQtyMap.get(key) || 0;
        const remainingReturnableQty = Math.max(0, orderedQty - alreadyReturnedQty);
        if (remainingReturnableQty <= 0) continue;

        normalizedItems.push({
          product_id: matched.product_id || null,
          branch_product_id: matched.branch_product_id || null,
          product_name: matched.product_name || '',
          product_image: matched.product_image || '',
          quantity: remainingReturnableQty,
          price: Number(matched.final_price ?? matched.unit_price ?? matched.price ?? 0),
          reason_detail: '',
        });
      }
    }

    if (normalizedItems.length === 0) {
      return res.status(400).json({ success: false, message: 'Không còn sản phẩm hợp lệ có thể đổi trả cho đơn hàng này' });
    }

    // Compute amount_requested strictly server-side (pro-rating any order-level coupon/voucher discount)
    const orderItemsGross = orderItems.reduce(
      (sum, line) => sum + Number(line.final_price ?? line.unit_price ?? line.price ?? 0) * Number(line.quantity || 1),
      0
    );
    const paidMerchandiseTotal = Math.max(0, Number(order.total_amount || 0) - Number(order.shipping_fee || 0));
    const returnedGross = normalizedItems.reduce(
      (sum, line) => sum + Number(line.price || 0) * Number(line.quantity || 1),
      0
    );
    const discountRatio = orderItemsGross > 0 ? Math.min(1, paidMerchandiseTotal / orderItemsGross) : 1;
    const proRatedAmount = Math.round(returnedGross * discountRatio);
    const serverAmountRequested = Math.min(remainingRefundable, Math.max(0, proRatedAmount));

    const created = await ReturnRequest.create({
      user_id: order.user_id,
      order_id: order._id,
      branch_id: order.branch_id || null,
      status: 'pending',
      reason: String(reason).trim(),
      description: String(description || '').trim(),
      refund_method: String(refund_method || 'original_payment'),
      contact_phone: String(contact_phone || '').trim(),
      amount_requested: serverAmountRequested,
      evidence_images: Array.isArray(evidence_images) ? evidence_images.filter(Boolean).map((url) => String(url)) : [],
      items: normalizedItems,
      timeline: [{
        status: 'pending',
        note: 'Yêu cầu đổi trả đã được tạo',
        by: req.userId,
        timestamp: new Date(),
      }],
    });

    await createUserNotification({
      userId: order.user_id,
      title: 'Yêu cầu đổi trả đã được tiếp nhận',
      message: `Mã yêu cầu: #${String(created._id).slice(-8).toUpperCase()}`,
      type: 'return_request',
      icon: 'assignment_return',
      link: '/account/returns',
      metadata: {
        return_request_id: String(created._id),
        order_id: String(order._id),
      },
    });

    return res.status(201).json({
      success: true,
      data: normalize(created),
      message: 'Đã tạo yêu cầu đổi trả',
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

export const cancel = async (req, res) => {
  try {
    if (isShipperUser(req.user)) {
      return res.status(403).json({ success: false, message: 'Shipper không có quyền hủy yêu cầu đổi trả' });
    }
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, message: 'ID yêu cầu đổi trả không hợp lệ' });
    }
    const doc = await ReturnRequest.findById(req.params.id);
    if (!doc) {
      return res.status(404).json({ success: false, message: 'Return request not found' });
    }

    if (!canAccessReturnRequest(req, doc)) {
      return res.status(403).json({ success: false, message: 'Forbidden' });
    }

    if (String(doc.status) !== 'pending') {
      return res.status(400).json({ success: false, message: 'Chỉ có thể hủy yêu cầu đang chờ xử lý' });
    }

    doc.status = 'cancelled';
    doc.timeline.push({
      status: 'cancelled',
      note: req.body?.note || 'Khách hàng đã hủy yêu cầu đổi trả',
      by: req.userId,
      timestamp: new Date(),
    });
    await doc.save();

    return res.json({ success: true, data: normalize(doc), message: 'Đã hủy yêu cầu đổi trả' });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

export const updateStatus = async (req, res) => {
  if (!isAdminStaffUser(req.user)) {
    return res.status(403).json({ success: false, message: 'Chỉ nhân viên/quản trị viên mới có quyền cập nhật trạng thái đổi trả' });
  }

  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(400).json({ success: false, message: 'ID yêu cầu đổi trả không hợp lệ' });
  }

  const RETURN_STATUS_TRANSITIONS = {
    pending: ['approved', 'rejected', 'cancelled'],
    approved: ['picked_up', 'refunded', 'closed'],
    picked_up: ['refunded', 'closed'],
    refunded: ['closed'],
    rejected: [],
    cancelled: [],
    closed: []
  };

  const lockKey = `return_request:${req.params.id}`;
  const lockVal = await acquireLock(lockKey, 15000);
  if (!lockVal) {
    return res.status(409).json({ success: false, message: 'Yêu cầu đổi trả đang được xử lý, vui lòng thử lại' });
  }

  const tx = await startOptionalTransaction();
  const session = tx.session;

  try {
    const doc = await ReturnRequest.findById(req.params.id).session(session);
    if (!doc) {
      await tx.abort();
      return res.status(404).json({ success: false, message: 'Return request not found' });
    }

    const currentStatus = String(doc.status || '').trim().toLowerCase();
    const nextStatus = String(req.body.status || '').trim().toLowerCase();
    if (!ALLOWED_RETURN_STATUSES.has(nextStatus)) {
      await tx.abort();
      return res.status(400).json({ success: false, message: 'Invalid status' });
    }

    // Strict status transitions validation
    const allowed = RETURN_STATUS_TRANSITIONS[currentStatus] || [];
    if (!allowed.includes(nextStatus)) {
      await tx.abort();
      return res.status(400).json({
        success: false,
        message: `Không thể chuyển trạng thái đổi trả từ "${currentStatus}" sang "${nextStatus}". Trạng thái hợp lệ: ${allowed.join(', ') || 'không có'}`
      });
    }

    doc.status = nextStatus;
    if (req.body.admin_note !== undefined) {
      doc.admin_note = String(req.body.admin_note || '');
    }

    if (['rejected', 'refunded', 'closed'].includes(nextStatus)) {
      doc.resolved_by = req.userId;
      doc.resolved_at = new Date();
    }

    const order = await Order.findById(doc.order_id).session(session);

    // ERP compliance: Restore physical inventory ONLY at 'picked_up' (or 'refunded' if not yet restored),
    // NEVER at 'approved' before goods are physically returned.
    if (['picked_up', 'refunded'].includes(nextStatus)) {
      if (Array.isArray(doc.items) && doc.items.length > 0) {
        if (doc.is_returned_to_stock !== true) {
          // 1. Restore stock inventory
          await inventoryService.restoreInventoryFromOrder(doc.items, session, doc.order_id);

          // Revert sold_count on BranchProduct & Product
          for (const returnedItem of doc.items) {
            const q = Number(returnedItem.quantity) || 0;
            if (!returnedItem.branch_product_id || q <= 0) continue;
            try {
              const bp = await BranchProduct.findById(returnedItem.branch_product_id).session(session);
              if (bp) {
                const decBp = Math.min(Number(bp.sold_count || 0), q);
                if (decBp > 0) {
                  await BranchProduct.updateOne({ _id: bp._id }, { $inc: { sold_count: -decBp } }, { session });
                }
                if (bp.product_id) {
                  const p = await Product.findById(bp.product_id).session(session);
                  if (p) {
                    const decP = Math.min(Number(p.sold_count || 0), q);
                    if (decP > 0) {
                      await Product.updateOne({ _id: p._id }, { $inc: { sold_count: -decP } }, { session });
                    }
                  }
                }
              }
            } catch (e) {
              console.warn('[ReturnRequest] sold_count revert error:', e.message);
            }
          }

          if (order) {
            const User = (await import('../models/User.js')).default;
            const { HotDeal } = await import('../models/Misc.js');
            const { restorePromotionsAndCoupons } = await import('../services/orderHardeningService.js');

            // 2. Restore hot deal remaining quantity and non-negative sold count
            for (const returnedItem of doc.items) {
              const orderItem = (order.items || []).find(
                (oi) => String(oi.branch_product_id) === String(returnedItem.branch_product_id)
              );
              if (orderItem && orderItem.hot_deal_id) {
                const q = Number(returnedItem.quantity) || 0;
                if (q > 0) {
                  const deal = await HotDeal.findById(orderItem.hot_deal_id).session(session);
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

            // 3. Deduct loyalty points earned for returned items (only if order was PAID / points awarded)
            const pointsWereAwarded = order.is_points_awarded === true || String(order.payment?.status || '').toUpperCase() === 'PAID';
            if (pointsWereAwarded) {
              const user = await User.findById(doc.user_id).session(session);
              if (user) {
                const pointsToDeduct = Math.floor(Number(doc.amount_requested || 0) / 10000);
                if (pointsToDeduct > 0) {
                  const balanceBefore = Number(user.lotte_points || 0);
                  const actualDeduct = Math.min(balanceBefore, pointsToDeduct);
                  const balanceAfter = Math.max(0, balanceBefore - actualDeduct);
                  if (actualDeduct > 0) {
                    await User.updateOne(
                      { _id: user._id },
                      { $inc: { lotte_points: -actualDeduct } },
                      { session }
                    );
                    const { LoyaltyTransaction } = await import('../models/Loyalty.js');
                    await LoyaltyTransaction.create([{
                      user_id: doc.user_id,
                      type: 'adjust',
                      points: -actualDeduct,
                      source: 'return_approved',
                      description: `Thu hồi điểm do đổi trả đơn #${doc.order_id}`,
                      order_id: doc.order_id,
                      balance_after: balanceAfter,
                    }], { session });
                  }
                }
              }
            }

            // 4. Restore coupons and promotions if all items are returned and not already restored
            const allReturned = (order.items || []).filter((oi) => !oi.is_gift).every((oi) => {
              const rit = doc.items.find((ri) => String(ri.branch_product_id) === String(oi.branch_product_id));
              return rit && Number(rit.quantity) >= Number(oi.quantity);
            });

            if (allReturned && (!order.is_coupon_restored || !order.is_promotion_restored)) {
              await restorePromotionsAndCoupons(order, session);
              order.is_coupon_restored = true;
              order.is_promotion_restored = true;
            }
          }

          doc.is_returned_to_stock = true;
        }

        // 5. Credit wallet ONLY when status is 'refunded', order was PAID, capped at remaining refundable amount
        if (nextStatus === 'refunded' && doc.is_refunded !== true) {
          if (order && String(order.payment?.status || '').toUpperCase() === 'PAID') {
            const remainingRefundable = Math.max(
              0,
              Number(order.total_amount || 0) - Number(order.refunded_amount || 0)
            );
            const refundAmount = Math.min(remainingRefundable, Math.max(0, Number(doc.amount_requested || 0)));

            if (refundAmount > 0) {
              const User = (await import('../models/User.js')).default;
              await User.findOneAndUpdate(
                { _id: doc.user_id },
                { $inc: { wallet_balance: refundAmount } },
                { new: true, session }
              );
              order.refunded_amount = Number(order.refunded_amount || 0) + refundAmount;
              const merchandiseCap = Math.max(0, Number(order.total_amount || 0) - Number(order.shipping_fee || 0));
              const isFullRefund =
                order.refunded_amount >= Number(order.total_amount || 0) ||
                (merchandiseCap > 0 && order.refunded_amount >= merchandiseCap);
              if (isFullRefund) {
                order.status = 'REFUNDED';
                order.payment.status = 'REFUNDED';
                order.is_wallet_refunded = true;
                order.tracking.history.push({
                  status: 'REFUNDED',
                  note: `Hoàn tiền toàn bộ qua yêu cầu đổi trả #${doc._id}`,
                  by: req.userId,
                  timestamp: new Date(),
                });
              }
            }
          }
          doc.is_refunded = true;
        }

        if (order) {
          await order.save(session ? { session } : {});
        }
      }
    }

    doc.timeline.push({
      status: nextStatus,
      note: String(req.body.note || ''),
      by: req.userId,
      timestamp: new Date(),
    });

    await doc.save(session ? { session } : {});

    // Write Audit Log
    try {
      const { logActivity } = await import('../services/auditService.js');
      await logActivity({
        userId: req.userId,
        userName: req.user?.full_name || req.user?.username || 'Staff',
        action: 'STATUS_CHANGE',
        entity: 'return_request',
        entityId: doc._id,
        details: { from_status: currentStatus, to_status: nextStatus, note: req.body.note || '' },
        ip: req.ip
      });
    } catch (auditErr) {
      console.error('[Audit] Failed to write status change audit log:', auditErr.message);
    }

    await tx.commit();

    await createUserNotification({
      userId: doc.user_id,
      title: 'Yêu cầu đổi trả được cập nhật',
      message: `Trạng thái mới: ${nextStatus}`,
      type: 'return_request',
      icon: 'assignment_return',
      link: '/account/returns',
      metadata: {
        return_request_id: String(doc._id),
        status: nextStatus,
      },
    });

    return res.json({ success: true, data: normalize(doc), message: 'Cập nhật trạng thái thành công' });
  } catch (err) {
    await tx.abort();
    return res.status(500).json({ success: false, message: err.message });
  } finally {
    await releaseLock(lockKey, lockVal);
  }
};
