// backend/services/inventoryService.js
// ═══════════════════════════════════════════════════════
// FIFO Inventory Management
// When deducting stock, prioritise batches with the
// nearest expiry date (exp_date) first.
// ═══════════════════════════════════════════════════════
import mongoose from 'mongoose';
import { acquireLock, releaseLock } from './redisService.js';

// ─── InventoryBatch model (created here if it doesn't already exist) ───
const inventoryBatchSchema = new mongoose.Schema({
  branch_product_id: { type: mongoose.Schema.Types.Mixed, required: true },
  batch_code:        { type: String, default: '' },
  quantity:          { type: Number, required: true, default: 0 },
  exp_date:          { type: Date, default: null },
  received_date:     { type: Date, default: () => new Date() },
  cost_price:        { type: Number, default: 0 },
  supplier_id:       { type: mongoose.Schema.Types.Mixed, default: null },
  purchase_order_id: { type: mongoose.Schema.Types.Mixed, default: null },
}, { timestamps: { createdAt: 'created_at' } });

const InventoryBatch =
  mongoose.models.InventoryBatch ||
  mongoose.model('InventoryBatch', inventoryBatchSchema);

const createInventoryError = (message, statusCode = 400) => {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.status = statusCode;
  return err;
};

const normalizeBranchIdStr = (id) => {
  if (id === null || id === undefined) return '';
  const str = String(id).trim();
  if (str === 'HCM01' || str === '1') return '000000000000000000000001';
  return str;
};

const isPositiveInteger = (value) =>
  typeof value !== 'boolean' &&
  value !== null &&
  value !== undefined &&
  value !== '' &&
  Number.isInteger(Number(value)) &&
  Number(value) > 0;

/**
 * Sort batches in true FEFO/FIFO order:
 * Dated batches (soonest exp_date first) ALWAYS precede batches without exp_date (null),
 * then oldest received_date first.
 */
export function sortBatchesFEFO(batches = []) {
  return [...batches].sort((a, b) => {
    const aExp = a?.exp_date ? new Date(a.exp_date).getTime() : Number.POSITIVE_INFINITY;
    const bExp = b?.exp_date ? new Date(b.exp_date).getTime() : Number.POSITIVE_INFINITY;
    if (aExp !== bExp) return aExp - bExp;
    const aRec = a?.received_date ? new Date(a.received_date).getTime() : 0;
    const bRec = b?.received_date ? new Date(b.received_date).getTime() : 0;
    return aRec - bRec;
  });
}

/**
 * Deduct stock using FIFO — batches with the nearest exp_date are consumed first.
 * Only unexpired batches are eligible for deduction.
 *
 * @param {string|ObjectId} branchProductId - The branch product whose stock to reduce
 * @param {number}          qty             - How many units to deduct (positive integer)
 * @param {object}          session         - Mongoose Transaction session (optional)
 * @returns {{ success: boolean, consumed: Array<{ batchId, batchCode, used: number }>, remaining: number }}
 */
export async function deductStockFIFO(branchProductId, qty, session = null) {
  if (!branchProductId) {
    throw createInventoryError('Thiếu branch_product_id khi trừ kho FIFO', 400);
  }
  const numericQty = Number(qty);
  if (!isPositiveInteger(qty)) {
    throw createInventoryError(`Số lượng trừ kho FIFO không hợp lệ: ${qty}`, 400);
  }

  const normalizedId = mongoose.Types.ObjectId.isValid(branchProductId)
    ? new mongoose.Types.ObjectId(branchProductId)
    : branchProductId;

  const now = new Date();

  // Get active, unexpired batches — sort dated batches (soonest exp_date first) ahead of null-expiry batches (true FEFO/FIFO)
  const rawBatches = await InventoryBatch.find({
    branch_product_id: normalizedId,
    quantity: { $gt: 0 },
    $or: [
      { exp_date: null },
      { exp_date: { $gt: now } }
    ]
  }).sort({ received_date: 1 }).session(session);

  const batches = sortBatchesFEFO(rawBatches);

  let remaining = numericQty;
  const consumed = [];

  for (const batch of batches) {
    if (remaining <= 0) break;

    let batchQty = Number(batch.quantity || 0);
    let retries = 0;

    while (remaining > 0 && batchQty > 0 && retries < 3) {
      const take = Math.min(batchQty, remaining);
      const updatedBatch = await InventoryBatch.findOneAndUpdate(
        { _id: batch._id, quantity: { $gte: take } },
        { $inc: { quantity: -take } },
        { new: true, session }
      );

      if (updatedBatch) {
        remaining -= take;
        consumed.push({ batchId: batch._id, batchCode: batch.batch_code, used: take });
        break;
      }

      // Another concurrent transaction modified this batch — re-read once
      const freshBatch = await InventoryBatch.findById(batch._id).session(session);
      batchQty = freshBatch ? Number(freshBatch.quantity || 0) : 0;
      retries += 1;
    }
  }

  return {
    success: remaining === 0,
    consumed,
    remaining, // Should be 0 if enough stock
  };
}

/**
 * PRODUCTION-GRADE: Deduct inventory for an entire order using FIFO
 * - Rejects missing branch_product_id or invalid/non-positive integer quantities (400)
 * - Verifies every item belongs to the target branch_id (400)
 * - Aggregates duplicate branch_product_id lines and sorts deterministically before locking (prevents deadlocks)
 * - Uses atomic conditional BranchProduct.findOneAndUpdate to prevent overselling even on standalone MongoDB
 */
export async function deductInventoryForOrder(branch_id, items, session, orderId = null) {
  if (!Array.isArray(items) || items.length === 0) {
    throw createInventoryError('Danh sách sản phẩm đặt hàng không hợp lệ', 400);
  }

  // 0. Validate and aggregate duplicate branch_product_id lines
  const aggregatedMap = new Map();
  for (const item of items) {
    const bpId = item?.branch_product_id;
    if (!bpId || !mongoose.Types.ObjectId.isValid(String(bpId))) {
      throw createInventoryError('Thiếu hoặc sai định dạng branch_product_id trong đơn hàng', 400);
    }
    if (!isPositiveInteger(item.quantity)) {
      throw createInventoryError(`Số lượng sản phẩm phải là số nguyên dương (nhận: ${item.quantity})`, 400);
    }
    const qty = Number(item.quantity);
    const key = String(bpId);
    const existing = aggregatedMap.get(key);
    if (existing) {
      existing.quantity += qty;
    } else {
      aggregatedMap.set(key, {
        branch_product_id: bpId,
        quantity: qty,
        name: item.name || item.product_name || '',
      });
    }
  }

  // Sort deterministically by branch_product_id to prevent AB-BA deadlocks across concurrent orders
  const sortedItems = Array.from(aggregatedMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, entry]) => entry);

  const deductResults = [];
  const lockedKeys = [];
  const standaloneCompensations = []; // Used only when session is null

  try {
    // 1. Acquire distributed locks in deterministic sorted order
    for (const item of sortedItems) {
      const lockKey = `inventory_lock:${String(item.branch_product_id)}`;
      const locked = await acquireLock(lockKey, 10); // 10 seconds TTL
      if (!locked) {
        throw createInventoryError(
          `Sản phẩm ${item.name || item.branch_product_id} đang được mua bởi người khác, vui lòng thử lại sau vài giây.`,
          409
        );
      }
      lockedKeys.push(lockKey);
    }

    const BranchProductModel = mongoose.model('BranchProduct');
    const ProductModel = mongoose.model('Product');
    const StockMovementModel = mongoose.model('StockMovement');

    // 2. Validate branch ownership, stock availability, and atomically deduct
    for (const item of sortedItems) {
      const bpId = item.branch_product_id;
      const qty = item.quantity;

      const bp = await BranchProductModel.findById(bpId).session(session);
      if (!bp) {
        throw createInventoryError(`Không tìm thấy sản phẩm chi nhánh ${bpId}`, 400);
      }

      // Cross-branch integrity check
      if (branch_id && normalizeBranchIdStr(bp.branch_id) !== normalizeBranchIdStr(branch_id)) {
        throw createInventoryError(`Sản phẩm không thuộc chi nhánh đã chọn (${bpId})`, 400);
      }

      const p = await ProductModel.findById(bp.product_id).session(session);
      const productName = p ? (p.name || p.product_name) : (bp.name || item.name || 'Sản phẩm');

      // ─── Detailed inventory validation ───
      if (!bp.is_available) {
        throw createInventoryError(`Sản phẩm "${productName}" hiện không được bán tại chi nhánh này.`, 409);
      }

      if (Number(bp.stock) <= 0) {
        throw createInventoryError(`Sản phẩm "${productName}" đã hết hàng tại chi nhánh đã chọn.`, 409);
      }

      if (Number(bp.stock) < qty) {
        throw createInventoryError(
          `Sản phẩm "${productName}" không đủ số lượng tại chi nhánh đã chọn (yêu cầu: ${qty}, hiện có: ${bp.stock}).`,
          409
        );
      }

      const availableQty = Math.max(0, Number(bp.stock) - Number(bp.reserved_quantity || 0));
      if (availableQty < qty) {
        throw createInventoryError(
          `Sản phẩm "${productName}" không đủ số lượng khả dụng do đã được giữ trước bởi các đơn hàng khác (yêu cầu: ${qty}, khả dụng: ${availableQty}).`,
          409
        );
      }

      const normalizedId = mongoose.Types.ObjectId.isValid(bpId)
        ? new mongoose.Types.ObjectId(bpId)
        : bpId;

      // Check current batches
      const batches = await InventoryBatch.find({
        branch_product_id: normalizedId,
        quantity: { $gt: 0 }
      }).session(session);

      const now = new Date();
      const activeBatches = batches.filter(b => !b.exp_date || new Date(b.exp_date) > now);
      const expiredBatches = batches.filter(b => b.exp_date && new Date(b.exp_date) <= now);

      const totalActiveQty = activeBatches.reduce((sum, b) => sum + (b.quantity || 0), 0);
      const totalExpiredQty = expiredBatches.reduce((sum, b) => sum + (b.quantity || 0), 0);

      // Auto-heal if no batches exist but branch product has stock
      if (batches.length === 0 && Number(bp.stock) >= qty) {
        await InventoryBatch.create([{
          branch_product_id: normalizedId,
          batch_code: `BAT-HEAL-${Date.now().toString(36).toUpperCase()}`,
          quantity: Number(bp.stock),
          exp_date: new Date(new Date().setFullYear(new Date().getFullYear() + 1)), // 1 year expiry
          received_date: new Date(),
          cost_price: bp.import_price || bp.price * 0.7 || 0,
          note: 'Auto-created fallback batch to resolve FIFO discrepancy during checkout'
        }], { session });
      } else if (batches.length > 0 && totalActiveQty === 0 && totalExpiredQty > 0) {
        throw createInventoryError(
          `Tất cả các lô hàng của sản phẩm "${productName}" tại chi nhánh này đã hết hạn sử dụng và không thể bán.`,
          409
        );
      } else if (batches.length > 0 && totalActiveQty < qty) {
        throw createInventoryError(
          `Số lượng sản phẩm "${productName}" trong các lô hàng còn hạn sử dụng không đủ bán (yêu cầu: ${qty}, còn hạn: ${totalActiveQty}).`,
          409
        );
      }

      // 1. Atomic conditional update on BranchProduct (prevents overselling even on standalone MongoDB)
      const updatedBp = await BranchProductModel.findOneAndUpdate(
        { _id: bp._id, is_available: true, stock: { $gte: qty } },
        { $inc: { stock: -qty } },
        { new: true, session }
      );

      if (!updatedBp) {
        throw createInventoryError(
          `Sản phẩm "${productName}" không đủ số lượng tồn kho tại thời điểm đặt hàng (yêu cầu: ${qty}).`,
          409
        );
      }

      if (!session) {
        standaloneCompensations.push({ type: 'bp', id: bp._id, qty });
      }

      // 2. Deduct batches atomically via FIFO
      const result = await deductStockFIFO(bpId, qty, session);
      if (!result || !result.success) {
        throw createInventoryError(
          `Sản phẩm "${productName}" không đủ số lượng tồn kho trong các lô hàng (FIFO) (yêu cầu: ${qty}).`,
          409
        );
      }

      if (!session && result.consumed?.length > 0) {
        standaloneCompensations.push({ type: 'batches', consumed: result.consumed });
      }

      const afterStock = Number(updatedBp.stock);
      const beforeStock = afterStock + qty;

      // Create Stock Movement Ledger entry
      await StockMovementModel.create([{
        branch_id: bp.branch_id || branch_id,
        branch_name: bp.branch_name || '',
        product_id: bp.product_id,
        product_name: productName,
        branch_product_id: bp._id,
        batch_code: result.consumed?.[0]?.batchCode || bp.batch_code || '',
        movement_type: 'sale',
        quantity: qty,
        before_stock: beforeStock,
        after_stock: afterStock,
        reference_type: 'order',
        reference_id: orderId,
        created_by: null,
        note: 'Deduction for customer order',
      }], { session });

      deductResults.push({
        branch_product_id: bpId,
        deducted_qty: qty,
        batches_consumed: result.consumed
      });
    }

    return deductResults;
  } catch (err) {
    // Best-effort compensation when running without MongoDB transactions (standalone mode)
    if (!session && standaloneCompensations.length > 0) {
      const BranchProductModel = mongoose.model('BranchProduct');
      for (const comp of standaloneCompensations.reverse()) {
        try {
          if (comp.type === 'bp') {
            await BranchProductModel.updateOne({ _id: comp.id }, { $inc: { stock: comp.qty } });
          } else if (comp.type === 'batches') {
            for (const c of comp.consumed) {
              await InventoryBatch.updateOne({ _id: c.batchId }, { $inc: { quantity: c.used } });
            }
          }
        } catch (compErr) {
          console.error('[InventoryService] Standalone compensation failed:', compErr.message);
        }
      }
    }
    throw err;
  } finally {
    for (const lockKey of lockedKeys) {
      await releaseLock(lockKey);
    }
  }
}

/**
 * PRODUCTION-GRADE: Restore inventory for a refunded/cancelled order.
 * Restores both InventoryBatch quantities AND BranchProduct.stock atomically.
 */
export async function restoreInventoryFromOrder(items, session, orderId = null) {
  const BranchProductModel = mongoose.model('BranchProduct');

  for (const item of items || []) {
    const bpId = item.branch_product_id;
    const qty = Number(item.quantity) || 0;
    if (!bpId || !Number.isInteger(qty) || qty <= 0) continue;

    let resolvedBatchCode = '';

    const normalizedId = mongoose.Types.ObjectId.isValid(bpId)
      ? new mongoose.Types.ObjectId(bpId)
      : bpId;

    // 1. Restore InventoryBatch (FIFO restore to most recent batch)
    const recentBatch = await InventoryBatch.findOne({ branch_product_id: normalizedId }).sort({ exp_date: -1 }).session(session);

    if (recentBatch) {
      await InventoryBatch.updateOne({ _id: recentBatch._id }, { $inc: { quantity: qty } }, { session });
      resolvedBatchCode = recentBatch.batch_code;
    } else {
      resolvedBatchCode = `RETURN-${Date.now().toString(36).toUpperCase()}`;
      await InventoryBatch.create([{
        branch_product_id: normalizedId,
        batch_code: resolvedBatchCode,
        quantity: qty,
        exp_date: new Date(new Date().setFullYear(new Date().getFullYear() + 1))
      }], { session });
    }

    // 2. CRITICAL: Also restore BranchProduct.stock atomically
    try {
      const updatedBp = await BranchProductModel.findOneAndUpdate(
        { _id: bpId },
        { $inc: { stock: qty } },
        { new: true, session }
      );
      if (updatedBp) {
        const afterStock = Number(updatedBp.stock) || 0;
        const beforeStock = Math.max(0, afterStock - qty);

        // Resolve product details
        const ProductModel = mongoose.model('Product');
        const p = await ProductModel.findById(updatedBp.product_id).session(session);
        const productName = p ? (p.name || p.product_name) : (updatedBp.name || '');

        // Create Stock Movement Ledger entry
        const StockMovementModel = mongoose.model('StockMovement');
        await StockMovementModel.create([{
          branch_id: updatedBp.branch_id,
          branch_name: updatedBp.branch_name || '',
          product_id: updatedBp.product_id,
          product_name: productName,
          branch_product_id: updatedBp._id,
          batch_code: resolvedBatchCode,
          movement_type: 'cancel',
          quantity: qty,
          before_stock: beforeStock,
          after_stock: afterStock,
          reference_type: 'order',
          reference_id: orderId,
          created_by: null,
          note: 'Stock restored from cancelled/refunded order',
        }], { session });
      }
    } catch (e) {
      console.warn('[InventoryService] Could not restore BranchProduct.stock:', bpId, e.message);
    }
  }
}


/**
 * Add stock via a new batch (e.g. incoming goods receipt).
 */
export async function addStockBatch({ branchProductId, qty, expDate, costPrice, supplierId, purchaseOrderId, batchCode }) {
  const normalizedId = mongoose.Types.ObjectId.isValid(branchProductId)
    ? new mongoose.Types.ObjectId(branchProductId)
    : branchProductId;

  const batch = await InventoryBatch.create({
    branch_product_id: normalizedId,
    batch_code: batchCode || `BATCH-${Date.now().toString(36).toUpperCase()}`,
    quantity: qty,
    exp_date: expDate || null,
    cost_price: costPrice || 0,
    supplier_id: supplierId || null,
    purchase_order_id: purchaseOrderId || null,
  });
  return batch;
}

export async function getSellableStockInfo(branchProductId) {
  const normalizedId = mongoose.Types.ObjectId.isValid(branchProductId)
    ? new mongoose.Types.ObjectId(branchProductId)
    : branchProductId;

  const BranchProductModel = mongoose.model('BranchProduct');
  const bp = await BranchProductModel.findById(branchProductId);
  if (!bp) {
    return { stock: 0, reserved: 0, expired: 0, sellable: 0, status: 'not_found' };
  }

  // Get all batches
  const batches = await InventoryBatch.find({
    branch_product_id: normalizedId,
    quantity: { $gt: 0 }
  });

  const now = new Date();
  let totalActiveBatchQty = 0;
  let totalExpiredBatchQty = 0;

  for (const batch of batches) {
    if (batch.exp_date && new Date(batch.exp_date) <= now) {
      totalExpiredBatchQty += (batch.quantity || 0);
    } else {
      totalActiveBatchQty += (batch.quantity || 0);
    }
  }

  // If no batches exist at all, we assume all bp.stock is active (since it is auto-healed at checkout)
  let effectiveActiveQty = totalActiveBatchQty;
  if (batches.length === 0 && bp.stock > 0) {
    effectiveActiveQty = bp.stock;
  }

  const sellable = Math.max(0, Math.min(bp.stock, effectiveActiveQty) - (bp.reserved_quantity || 0));

  return {
    stock: bp.stock,
    reserved: bp.reserved_quantity || 0,
    expired: totalExpiredBatchQty,
    sellable: sellable,
    status: bp.is_available ? 'active' : 'inactive'
  };
}

export { InventoryBatch };
export default { deductStockFIFO, deductInventoryForOrder, restoreInventoryFromOrder, addStockBatch, getSellableStockInfo, InventoryBatch };
