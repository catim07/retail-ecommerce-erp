import mongoose from 'mongoose';
import Cart from '../models/Cart.js';
import BranchProduct from '../models/BranchProduct.js';
import Product from '../models/Product.js';
import { resolveProductPricing } from '../services/pricingResolverService.js';

const normalizeBranchIdStr = (id) => {
  if (id === null || id === undefined) return '';
  const str = String(id).trim();
  if (str === 'HCM01' || str === '1') return '000000000000000000000001';
  return str;
};

const parsePositiveInteger = (value) => {
  if (typeof value === 'boolean' || value === null || value === undefined || value === '') {
    return NaN;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < 1) {
    return NaN;
  }
  return parsed;
};

const normalizeQuantity = (value, maxStock, maxLimit) => {
  const safeValue = parsePositiveInteger(value);
  if (!Number.isFinite(safeValue)) return { quantity: NaN, maxAllowed: 0, wasClamped: false };

  const stockValue = Number(maxStock);
  const limitValue = Number(maxLimit);
  const normalizedMaxStock = Number.isFinite(stockValue) ? Math.max(0, Math.floor(stockValue)) : 0;
  const normalizedMaxLimit = Number.isFinite(limitValue) && limitValue > 0 ? Math.floor(limitValue) : 99;

  if (normalizedMaxStock <= 0) {
    return { quantity: 0, maxAllowed: 0, wasClamped: true };
  }

  const maxAllowed = Math.min(normalizedMaxStock, normalizedMaxLimit);

  let finalQty = safeValue;
  let wasClamped = false;
  if (finalQty > maxAllowed) {
    finalQty = maxAllowed;
    wasClamped = true;
  }

  return { quantity: finalQty, maxAllowed, wasClamped };
};

// Helper to populate branchProduct and product info dynamically
const populateCartItems = async (cart) => {
  if (!cart || !cart.items || cart.items.length === 0) return cart;
  
  const populatedItems = await Promise.all(cart.items.map(async (item) => {
    const itemObj = item.toObject ? item.toObject() : { ...item };
    
    // Fetch BranchProduct
    let branchProduct = null;
    try {
      if (item.branch_product_id) {
        branchProduct = await BranchProduct.findById(item.branch_product_id);
      }
    } catch(e) {}
    
    if (branchProduct) {
      const bpObj = branchProduct.toObject ? branchProduct.toObject() : { ...branchProduct };
      bpObj.id = branchProduct._id;
      
      // Fetch Product
      try {
        if (bpObj.product_id) {
          const product = await Product.findById(bpObj.product_id);
          if (product) {
            const pObj = product.toObject ? product.toObject() : { ...product };
            pObj.id = product._id;
            bpObj.product = pObj;

            // Resolve dynamic price
            const pricingResolved = await resolveProductPricing(product, branchProduct, cart.branch_id, { now: new Date() });
            
            // Override price and unit_price under itemObj and branchProduct
            itemObj.price = pricingResolved.effective_price;
            itemObj.unit_price = pricingResolved.effective_price;
            itemObj.original_price = pricingResolved.original_price;
            itemObj.discount_percent = pricingResolved.discount_percent;
            itemObj.effective_price = pricingResolved.effective_price;
            itemObj.pricing_source = pricingResolved.pricing_source;
            itemObj.active_hot_deal = pricingResolved.active_hot_deal;
            itemObj.active_promotion = pricingResolved.active_promotion;
            itemObj.pricing = pricingResolved;

            bpObj.price = pricingResolved.effective_price;
            bpObj.original_price = pricingResolved.original_price;
            bpObj.discount_percent = pricingResolved.discount_percent;
            bpObj.effective_price = pricingResolved.effective_price;
            bpObj.pricing_source = pricingResolved.pricing_source;
            bpObj.active_hot_deal = pricingResolved.active_hot_deal;
            bpObj.active_promotion = pricingResolved.active_promotion;
            bpObj.pricing = pricingResolved;
          }
        }
      } catch(e) {}
      
      itemObj.branchProduct = bpObj;
    }
    return itemObj;
  }));
  
  const cartObj = cart.toObject ? cart.toObject() : { ...cart };
  cartObj.items = populatedItems;
  return cartObj;
};

// GET /api/cart?branch_id=xxx  (auth required, user from JWT)
export const getCart = async (req, res) => {
  try {
    const userId = req.userId;
    const branchId = req.query.branch_id;

    if (!branchId) {
      return res.status(400).json({ success: false, message: 'branch_id is required' });
    }

    let cart = await Cart.findOne({ user_id: userId, branch_id: branchId });
    if (!cart) {
      cart = { user_id: userId, branch_id: branchId, items: [] };
    }
    const populatedCart = await populateCartItems(cart);
    return res.json({ success: true, data: populatedCart });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// GET /api/cart/all-branches  (get carts for all branches for current user)
export const getAllBranchCarts = async (req, res) => {
  try {
    const userId = req.userId;
    const carts = await Cart.find({ user_id: userId });
    // Return as a map: { branchId: items[] }
    const result = {};
    for (const cart of carts) {
      const populated = await populateCartItems(cart);
      result[cart.branch_id] = populated.items || [];
    }
    return res.json({ success: true, data: result });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// POST /api/cart/items  (add item to cart for a specific branch)
export const addItem = async (req, res) => {
  try {
    const userId = req.userId;
    const { branch_id, branch_product_id, quantity = 1 } = req.body;

    if (!branch_id) {
      return res.status(400).json({ success: false, message: 'branch_id is required' });
    }
    if (!branch_product_id || !mongoose.Types.ObjectId.isValid(String(branch_product_id))) {
      return res.status(400).json({ success: false, message: 'branch_product_id không hợp lệ' });
    }

    const baseQuantity = parsePositiveInteger(quantity);
    if (!Number.isFinite(baseQuantity)) {
      return res.status(400).json({ success: false, message: 'Số lượng phải là số nguyên dương (>= 1)' });
    }

    const branchProduct = await BranchProduct.findById(branch_product_id).lean();
    if (!branchProduct) {
      return res.status(404).json({ success: false, message: 'Branch product not found' });
    }

    // Validate item belongs to the requested branch
    if (normalizeBranchIdStr(branchProduct.branch_id) !== normalizeBranchIdStr(branch_id)) {
      return res.status(400).json({ success: false, message: 'Sản phẩm không thuộc chi nhánh đã chọn' });
    }

    // Reject unavailable or out-of-stock products
    if (!branchProduct.is_available || Number(branchProduct.stock) <= 0) {
      return res.status(400).json({ success: false, message: 'Sản phẩm hiện đã hết hàng tại chi nhánh này' });
    }

    // Detect cross-branch conflict
    const otherCart = await Cart.findOne({ user_id: userId, branch_id: { $ne: branch_id }, items: { $not: { $size: 0 } } });
    if (otherCart && req.body.clear_other_carts !== true) {
      return res.status(409).json({
        success: false,
        code: 'CROSS_BRANCH_CONFLICT',
        message: 'Bạn đang có sản phẩm ở giỏ hàng thuộc chi nhánh khác. Bạn có muốn xóa giỏ hàng cũ để tiếp tục không?',
        data: { other_branch_id: otherCart.branch_id }
      });
    }

    if (req.body.clear_other_carts === true) {
      await Cart.updateMany({ user_id: userId, branch_id: { $ne: branch_id } }, { $set: { items: [] } });
    }

    let cart = await Cart.findOne({ user_id: userId, branch_id });
    if (!cart) {
      cart = new Cart({ user_id: userId, branch_id, items: [] });
    }

    // Always resolve price & product metadata strictly server-side (never trust client price)
    let resolvedPrice = Number(branchProduct.price || 0);
    let resolvedName = '';
    let resolvedImage = '';
    if (branchProduct.product_id) {
      const product = await Product.findById(branchProduct.product_id).lean();
      if (product) {
        resolvedName = product.name || product.product_name || '';
        resolvedImage = product.thumbnail || product.image || product.product_image || '';
        const pricingResolved = await resolveProductPricing(product, branchProduct, branch_id, { now: new Date() });
        resolvedPrice = Number(pricingResolved.effective_price ?? branchProduct.price ?? 0);
      }
    }

    const existing = cart.items.find(i => String(i.branch_product_id) === String(branch_product_id));
    let wasClamped = false;
    let maxAllowed = null;

    if (existing) {
      const normalized = normalizeQuantity(Number(existing.quantity || 0) + baseQuantity, branchProduct.stock, branchProduct.max_purchase_limit);
      if (!Number.isFinite(normalized.quantity) || normalized.quantity < 1) {
        return res.status(400).json({ success: false, message: 'Sản phẩm hiện đã hết hàng tại chi nhánh này' });
      }
      existing.quantity = normalized.quantity;
      wasClamped = normalized.wasClamped;
      maxAllowed = normalized.maxAllowed;
      existing.price = resolvedPrice;
      existing.unit_price = resolvedPrice;
      if (resolvedName) existing.product_name = resolvedName;
      if (resolvedImage) existing.product_image = resolvedImage;
    } else {
      const normalized = normalizeQuantity(baseQuantity, branchProduct.stock, branchProduct.max_purchase_limit);
      if (!Number.isFinite(normalized.quantity) || normalized.quantity < 1) {
        return res.status(400).json({ success: false, message: 'Sản phẩm hiện đã hết hàng tại chi nhánh này' });
      }
      wasClamped = normalized.wasClamped;
      maxAllowed = normalized.maxAllowed;
      cart.items.push({
        branch_product_id,
        quantity: normalized.quantity,
        price: resolvedPrice,
        unit_price: resolvedPrice,
        product_name: resolvedName,
        product_image: resolvedImage,
      });
    }
    await cart.save();
    
    // Populate before returning so frontend gets full info right away
    const populatedCart = await populateCartItems(cart);
    const message = wasClamped && maxAllowed
      ? `Số lượng đã được điều chỉnh theo tồn kho (tối đa ${maxAllowed})`
      : 'Đã thêm vào giỏ hàng';

    if (global.io) {
      global.io.to(`user_${userId}`).emit('cart_updated', { branch_id, cart: populatedCart });
    }

    return res.json({ success: true, data: populatedCart, message });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// PUT /api/cart/items/:branchProductId
export const updateItem = async (req, res) => {
  try {
    const userId = req.userId;
    const { branch_id, quantity } = req.body;
    const branchProductId = req.params.id;

    if (!branch_id) {
      return res.status(400).json({ success: false, message: 'branch_id is required' });
    }
    if (!branchProductId || !mongoose.Types.ObjectId.isValid(String(branchProductId))) {
      return res.status(400).json({ success: false, message: 'branch_product_id không hợp lệ' });
    }

    const baseQuantity = parsePositiveInteger(quantity);
    if (!Number.isFinite(baseQuantity)) {
      return res.status(400).json({ success: false, message: 'Số lượng phải là số nguyên dương (>= 1)' });
    }

    const cart = await Cart.findOne({ user_id: userId, branch_id });
    if (!cart) return res.status(404).json({ success: false, message: 'Cart not found' });

    const item = cart.items.find(i => String(i.branch_product_id) === String(branchProductId));
    if (!item) return res.status(404).json({ success: false, message: 'Item not found in cart' });

    const branchProduct = await BranchProduct.findById(branchProductId).lean();
    if (!branchProduct) {
      return res.status(404).json({ success: false, message: 'Branch product not found' });
    }

    if (normalizeBranchIdStr(branchProduct.branch_id) !== normalizeBranchIdStr(branch_id)) {
      return res.status(400).json({ success: false, message: 'Sản phẩm không thuộc chi nhánh đã chọn' });
    }

    if (!branchProduct.is_available || Number(branchProduct.stock) <= 0) {
      return res.status(400).json({ success: false, message: 'Sản phẩm hiện đã hết hàng tại chi nhánh này' });
    }

    const normalized = normalizeQuantity(baseQuantity, branchProduct.stock, branchProduct.max_purchase_limit);
    if (!Number.isFinite(normalized.quantity) || normalized.quantity < 1) {
      return res.status(400).json({ success: false, message: 'Sản phẩm hiện đã hết hàng tại chi nhánh này' });
    }

    item.quantity = normalized.quantity;
    if (branchProduct.product_id) {
      const product = await Product.findById(branchProduct.product_id).lean();
      if (product) {
        const pricingResolved = await resolveProductPricing(product, branchProduct, branch_id, { now: new Date() });
        item.price = Number(pricingResolved.effective_price ?? branchProduct.price ?? 0);
        item.unit_price = item.price;
      }
    }
    await cart.save();
    
    const populatedCart = await populateCartItems(cart);
    const message = normalized.wasClamped && normalized.maxAllowed
      ? `Số lượng đã được điều chỉnh theo tồn kho (tối đa ${normalized.maxAllowed})`
      : undefined;

    if (global.io) {
      global.io.to(`user_${userId}`).emit('cart_updated', { branch_id, cart: populatedCart });
    }

    return res.json({ success: true, data: populatedCart, message });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// DELETE /api/cart/items/:branchProductId?branch_id=xxx
export const removeItem = async (req, res) => {
  try {
    const userId = req.userId;
    const branchProductId = req.params.id;
    const branchId = req.query.branch_id || req.body?.branch_id;

    if (!branchId) {
      return res.status(400).json({ success: false, message: 'branch_id is required' });
    }

    const cart = await Cart.findOne({ user_id: userId, branch_id: branchId });
    if (!cart) return res.status(404).json({ success: false, message: 'Cart not found' });

    cart.items = cart.items.filter(
      i => String(i.branch_product_id) !== String(branchProductId) && String(i._id) !== String(branchProductId)
    );
    await cart.save();
    
    const populatedCart = await populateCartItems(cart);

    if (global.io) {
      global.io.to(`user_${userId}`).emit('cart_updated', { branch_id: branchId, cart: populatedCart });
    }

    return res.json({ success: true, data: populatedCart, message: 'Đã xóa khỏi giỏ hàng' });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// POST /api/cart/clear
export const clearCart = async (req, res) => {
  try {
    const userId = req.userId;
    const { branch_id } = req.body;

    if (branch_id) {
      // Clear specific branch cart
      await Cart.findOneAndUpdate({ user_id: userId, branch_id }, { items: [] });
      if (global.io) {
        global.io.to(`user_${userId}`).emit('cart_updated', { branch_id, cart: { user_id: userId, branch_id, items: [] } });
      }
      return res.json({ success: true, message: `Đã xóa giỏ hàng chi nhánh ${branch_id}` });
    } else {
      // Clear all carts for user
      await Cart.updateMany({ user_id: userId }, { items: [] });
      if (global.io) {
        global.io.to(`user_${userId}`).emit('cart_updated', { branch_id: 'all', cleared: true });
      }
      return res.json({ success: true, message: 'Đã xóa toàn bộ giỏ hàng' });
    }
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};
