import Promotion from '../models/Promotion.js';
import { PromotionUsage } from '../models/PromotionUsage.js';
import { Coupon, CouponUsage } from '../models/Coupon.js';
import { computeCampaignLifecycle } from './campaignLifecycleService.js';
import Product from '../models/Product.js';
import BranchProduct from '../models/BranchProduct.js';
import { resolveProductPricing } from './pricingResolverService.js';
import { calculateShippingDetails } from './shippingFeeService.js';

const DEFAULT_SHIPPING_FEE = 30000;

const createPricingError = (message, statusCode = 400) => {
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

const toNumber = (value, defaultValue = 0) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : defaultValue;
};

const asArray = (value) => (Array.isArray(value) ? value : []);

const toIdString = (value) => {
    if (value === null || value === undefined) return '';
    return String(value);
};

const buildIdSet = (arr) => new Set(asArray(arr).map((item) => toIdString(item)));

const isInSet = (set, value) => set.has(toIdString(value));

const isDateWindowActive = (entity, now) => {
    if (!entity) return false;
    if (entity.start_date && now < new Date(entity.start_date)) return false;
    if (entity.end_date && now > new Date(entity.end_date)) return false;
    return true;
};

const isStatusActive = (entity) => {
    if (!entity?.is_active) return false;
    const status = String(entity.status || '').toLowerCase();
    if (!status || status === 'active') return true;
    if (status === 'scheduled') return true;
    return !['draft', 'paused', 'expired'].includes(status);
};

const isBelowLimit = (limit, used) => {
    const normalizedLimit = Number(limit);
    if (!Number.isFinite(normalizedLimit) || normalizedLimit <= 0) return true;
    return toNumber(used, 0) < normalizedLimit;
};

const hasUsageQuota = (entity) => {
    const claimLikeUsed = toNumber(entity.claimed_count, toNumber(entity.used_count, toNumber(entity.usage_count, 0)));
    const usageLikeUsed = toNumber(entity.usage_count, toNumber(entity.used_count, 0));
    const claimLikeLimit = entity.total_quantity ?? entity.usage_limit;

    return (
        isBelowLimit(claimLikeLimit, claimLikeUsed)
        && isBelowLimit(entity.max_redemptions, usageLikeUsed)
    );
};

const isScopedToItem = (ruleLike, item, branchId) => {
    const excludedProducts = buildIdSet(ruleLike.excluded_product_ids);
    const excludedCategories = buildIdSet(ruleLike.excluded_category_ids);

    if (isInSet(excludedProducts, item.product_id)) return false;
    if (isInSet(excludedCategories, item.category_id)) return false;

    const scope = String(ruleLike.scope || 'all').toLowerCase();
    if (scope === 'all') return true;

    if (scope === 'product') {
        const targetProducts = buildIdSet(ruleLike.target_product_ids);
        return targetProducts.size > 0 && isInSet(targetProducts, item.product_id);
    }

    if (scope === 'category') {
        const targetCategories = buildIdSet(ruleLike.target_category_ids);
        return targetCategories.size > 0 && isInSet(targetCategories, item.category_id);
    }

    if (scope === 'branch') {
        const targetBranches = buildIdSet(ruleLike.target_branch_ids);
        return targetBranches.size > 0 && isInSet(targetBranches, branchId);
    }

    return false;
};

const meetsQuantityAndOrder = (ruleLike, item, orderSubtotal) => {
    const minQty = toNumber(ruleLike.min_quantity, 0);
    const minOrder = toNumber(ruleLike.min_order_amount, 0);
    if (minQty > 0 && toNumber(item.quantity, 0) < minQty) return false;
    if (minOrder > 0 && orderSubtotal < minOrder) return false;
    return true;
};

const calcDiscountByType = (ruleLike, lineSubtotal) => {
    const type = String(ruleLike.type || '').toLowerCase();
    const discountValue = toNumber(ruleLike.discount_value, 0);
    const maxDiscountAmount = toNumber(ruleLike.max_discount_amount, 0);

    if (type === 'percent' || type === 'flash_deal') {
        let discount = lineSubtotal * (discountValue / 100);
        if (maxDiscountAmount > 0) discount = Math.min(discount, maxDiscountAmount);
        return Math.max(0, discount);
    }

    if (type === 'fixed_amount') {
        return Math.max(0, Math.min(discountValue, lineSubtotal));
    }

    return 0;
};

const mergeGiftItems = (giftItems) => {
    const map = new Map();
    for (const gift of giftItems) {
        const key = `${toIdString(gift.product_id)}:${toIdString(gift.promotion_id)}`;
        if (!map.has(key)) {
            map.set(key, { ...gift });
        } else {
            const current = map.get(key);
            current.quantity += toNumber(gift.quantity, 0);
            map.set(key, current);
        }
    }
    return Array.from(map.values());
};

const normalizeCartItem = (item) => {
    const rawQty = item.quantity;
    const quantity = Number(rawQty);
    const hasClientPrice =
        item.client_price !== undefined && item.client_price !== null && item.client_price !== ''
            ? true
            : (item.price !== undefined && item.price !== null && item.price !== '') ||
              (item.unit_price !== undefined && item.unit_price !== null && item.unit_price !== '');
    const clientPrice = hasClientPrice
        ? Math.max(0, toNumber(item.client_price ?? item.price ?? item.unit_price, 0))
        : null;

    return {
        ...item,
        _id: item._id,
        branch_product_id: item.branch_product_id || item._id || null,
        product_id: item.product_id || null,
        category_id: item.category_id || null,
        name: item.name || item.product_name || 'Sản phẩm',
        product_name: item.product_name || item.name || 'Sản phẩm',
        product_image: item.product_image || item.image || '',
        quantity: Number.isFinite(quantity) ? quantity : NaN,
        price: clientPrice ?? 0,
        _client_price: clientPrice,
    };
};

const calcShippingVoucherDiscount = (coupon, originalType, shippingFeeBase) => {
    const feeBase = Math.max(0, toNumber(shippingFeeBase, 0));
    const discountValue = toNumber(coupon?.discount_value, 0);
    const maxDiscountAmount = toNumber(coupon?.max_discount_amount, 0);

    if (originalType === 'free_shipping' || (String(coupon?.voucher_type || '').toLowerCase() === 'shipping' && discountValue <= 0)) {
        return { freeShipping: true, discount: feeBase };
    }

    if (originalType === 'percent') {
        let discount = feeBase * (Math.min(100, Math.max(0, discountValue)) / 100);
        if (maxDiscountAmount > 0) {
            discount = Math.min(discount, maxDiscountAmount);
        }
        return { freeShipping: false, discount: Math.min(feeBase, Math.max(0, Math.round(discount))) };
    }

    if (originalType === 'fixed_amount') {
        return { freeShipping: false, discount: Math.min(feeBase, Math.max(0, discountValue)) };
    }

    return { freeShipping: false, discount: 0 };
};

export const normalizeCartItems = (cartItems) => asArray(cartItems).map(normalizeCartItem);

const getActivePromotionQuery = (now) => ({
    is_active: true,
    status: { $nin: ['draft', 'paused', 'expired'] },
    $and: [
        { $or: [{ start_date: null }, { start_date: { $lte: now } }] },
        { $or: [{ end_date: null }, { end_date: { $gte: now } }] },
    ],
});

const getActiveCouponQuery = (now) => ({
    is_active: true,
    $and: [
        { $or: [{ start_date: null }, { start_date: { $lte: now } }] },
        { $or: [{ end_date: null }, { end_date: { $gte: now } }] },
    ],
});

async function getPromotionUsageCountMap(promotionIds, userId, session = null) {
    if (!userId || promotionIds.length === 0) return new Map();
    const rows = await PromotionUsage.aggregate([
        {
            $match: {
                user_id: userId,
                promotion_id: { $in: promotionIds },
            },
        },
        {
            $group: {
                _id: '$promotion_id',
                count: { $sum: 1 },
            },
        },
    ]).session(session);

    const map = new Map();
    for (const row of rows) {
        map.set(toIdString(row._id), toNumber(row.count, 0));
    }
    return map;
}

export async function validateCouponForCart({
    code,
    voucher_id,
    branchId,
    cartItems,
    userId = null,
    now = new Date(),
    session = null,
}) {
    const normalizedItems = normalizeCartItems(cartItems);
    const totalQuantity = normalizedItems.reduce((sum, item) => sum + toNumber(item.quantity, 0), 0);
    const subtotal = normalizedItems.reduce((sum, item) => sum + (toNumber(item.price, 0) * toNumber(item.quantity, 0)), 0);

    let coupon = null;
    let isPromotion = false;

    if (code) {
        coupon = await Coupon.findOne({
            code: String(code || '').trim().toUpperCase(),
            ...getActiveCouponQuery(now),
        }).session(session);
    } else if (voucher_id) {
        coupon = await Coupon.findOne({
            _id: voucher_id,
            ...getActiveCouponQuery(now),
        }).session(session);
        if (!coupon) {
            coupon = await Promotion.findOne({
                _id: voucher_id,
                ...getActivePromotionQuery(now),
            }).session(session);
            isPromotion = true;
        }
    }

    if (!coupon) {
        return { valid: false, message: 'Mã giảm giá/Khuyến mãi không tồn tại hoặc đã hết hạn.' };
    }

    if (!isDateWindowActive(coupon, now)) {
        return { valid: false, message: 'Mã giảm giá ngoài thời gian áp dụng.' };
    }

    if (isPromotion) {
        if (!hasUsageQuota(coupon)) {
            return { valid: false, message: 'Khuyến mãi đã hết lượt sử dụng.' };
        }
        if (userId && coupon.usage_per_user) {
            const usageMap = await getPromotionUsageCountMap([coupon._id], userId, session);
            if ((usageMap.get(toIdString(coupon._id)) || 0) >= toNumber(coupon.usage_per_user, 1)) {
                return { valid: false, message: 'Bạn đã dùng hết lượt cho khuyến mãi này.' };
            }
        }
    } else {
        if (!isBelowLimit(coupon.total_quantity, toNumber(coupon.used_count, 0))) {
            return { valid: false, message: 'Mã giảm giá đã hết lượt sử dụng.' };
        }

        if (coupon.usage_limit && toNumber(coupon.used_count, 0) >= toNumber(coupon.usage_limit, 0)) {
            return { valid: false, message: 'Mã giảm giá đã hết lượt sử dụng.' };
        }
        if (userId && coupon.usage_per_user) {
            const userUsageCount = await CouponUsage.countDocuments({ coupon_id: coupon._id, user_id: userId }).session(session);
            if (userUsageCount >= toNumber(coupon.usage_per_user, 1)) {
                return { valid: false, message: 'Bạn đã dùng hết lượt cho mã giảm giá này.' };
            }
        }
    }

    if (coupon.min_order_amount && subtotal < toNumber(coupon.min_order_amount, 0)) {
        return {
            valid: false,
            message: `Đơn tối thiểu ${toNumber(coupon.min_order_amount, 0).toLocaleString('vi-VN')}đ để dùng mã này.`,
        };
    }

    if (coupon.min_quantity && totalQuantity < toNumber(coupon.min_quantity, 0)) {
        return {
            valid: false,
            message: `Giỏ hàng cần ít nhất ${toNumber(coupon.min_quantity, 0)} sản phẩm để dùng mã này.`,
        };
    }

    const eligibleItems = normalizedItems.filter((item) => isScopedToItem(coupon, item, branchId));
    const eligibleSubtotal = eligibleItems.reduce((sum, item) => sum + (toNumber(item.price, 0) * toNumber(item.quantity, 0)), 0);
    if (String(coupon.scope || 'all') !== 'all' && eligibleItems.length === 0) {
        return { valid: false, message: 'Mã giảm giá không áp dụng cho sản phẩm trong giỏ hàng hiện tại.' };
    }

    let couponDiscount = 0;

    // Support voucher_type = shipping without mutating the Mongoose document
    const originalType = String(coupon.type || '').toLowerCase();
    const isShippingCoupon = String(coupon.voucher_type || '').toLowerCase() === 'shipping';
    const isShippingVoucher = isShippingCoupon || originalType === 'free_shipping';
    const isFullFreeShipping = originalType === 'free_shipping' || (isShippingCoupon && toNumber(coupon.discount_value, 0) <= 0);

    if (isShippingVoucher) {
        // Shipping vouchers never provide product subtotal discounts
        couponDiscount = 0;
    } else {
        if (originalType === 'percent') {
            couponDiscount = eligibleSubtotal * (toNumber(coupon.discount_value, 0) / 100);
            if (coupon.max_discount_amount) {
                couponDiscount = Math.min(couponDiscount, toNumber(coupon.max_discount_amount, 0));
            }
        }
        if (originalType === 'fixed_amount') {
            couponDiscount = Math.min(toNumber(coupon.discount_value, 0), eligibleSubtotal);
        }
    }

    return {
        valid: true,
        coupon,
        is_promotion: isPromotion,
        original_type: originalType,
        is_shipping_voucher: isShippingVoucher,
        eligible_items: eligibleItems,
        eligible_subtotal: eligibleSubtotal,
        coupon_discount: Math.max(0, couponDiscount),
        free_shipping: isFullFreeShipping,
        points_multiplier: originalType === 'points' ? Math.max(1, toNumber(coupon.discount_value, 1)) : 1,
    };
}

export async function getApplicablePromotions({ cartItems, branchId, userId = null, now = new Date() }) {
    const normalizedItems = normalizeCartItems(cartItems);
    const subtotal = normalizedItems.reduce((sum, item) => sum + (item.price * item.quantity), 0);
    const promotions = await Promotion.find(getActivePromotionQuery(now)).sort({ priority: -1, created_at: -1 });
    const usageMap = await getPromotionUsageCountMap(promotions.map((p) => p._id), userId);

    return promotions
        .filter((promo) => isStatusActive(promo) && isDateWindowActive(promo, now) && hasUsageQuota(promo))
        .map((promo) => {
            const usedByUser = usageMap.get(toIdString(promo._id)) || 0;
            const perUserLimitOk = !promo.usage_per_user || usedByUser < toNumber(promo.usage_per_user, 1);
            const eligibleItems = normalizedItems.filter((item) => isScopedToItem(promo, item, branchId) && meetsQuantityAndOrder(promo, item, subtotal));
            return {
                ...promo.toObject(),
                ...computeCampaignLifecycle(promo, {
                    limitKeys: ['total_quantity', 'max_redemptions', 'usage_limit'],
                    usedKeys: ['claimed_count', 'usage_count'],
                }),
                eligible_item_count: eligibleItems.length,
                user_usage_count: usedByUser,
                user_can_use: perUserLimitOk,
            };
        })
        .filter((promo) => promo.eligible_item_count > 0 && promo.user_can_use);
}

export async function calculateCheckoutTotals(input, branchIdArg, couponCodeArg = null, userIdArg = null, productVoucherIdArg = null, shippingVoucherIdArg = null) {
    const options = Array.isArray(input)
        ? {
            cartItems: input,
            branchId: branchIdArg,
            couponCode: couponCodeArg,
            userId: userIdArg,
            productVoucherId: productVoucherIdArg,
            shippingVoucherId: shippingVoucherIdArg,
        }
        : (input || {});

    const now = options.now ? new Date(options.now) : new Date();
    let shippingFeeBase = toNumber(options.shippingFeeBase, DEFAULT_SHIPPING_FEE);
    const branchId = options.branchId;
    const couponCode = options.couponCode || null;
    const productVoucherId = options.productVoucherId || options.product_voucher_id || null;
    const shippingVoucherId = options.shippingVoucherId || options.shipping_voucher_id || null;
    const userId = options.userId || null;
    const session = options.session || null;

    const normalizedItems = normalizeCartItems(options.cartItems || options.items || []);
    if (normalizedItems.length === 0) {
        return {
            price_changed: false,
            original_total: 0,
            subtotal: 0,
            item_discounts: 0,
            promotion_discount: 0,
            coupon_discount: 0,
            discount_amount: 0,
            shipping_fee: 0,
            free_shipping_applied: false,
            final_total: 0,
            total: 0,
            points_earned: 0,
            items: [],
            gift_items: [],
            promotions_applied: [],
            applied_promotions: [],
            coupon_applied: null,
            product_voucher_applied: null,
            shipping_voucher_applied: null,
            coupon_error: null,
            product_voucher_error: null,
            shipping_voucher_error: null,
            breakdown: {
                subtotal: 0,
                item_discounts: 0,
                promotion_discount: 0,
                coupon_discount: 0,
                product_voucher_discount: 0,
                shipping_voucher_discount: 0,
                shipping_fee: 0,
                free_shipping_applied: false,
                points_earned: 0,
                final_total: 0,
            },
        };
    }

    // Recalculate authoritative server-side base prices from DB (never fall back to client-supplied price)
    let priceChanged = false;
    for (const item of normalizedItems) {
        if (!Number.isInteger(item.quantity) || item.quantity < 1) {
            throw createPricingError(`Số lượng sản phẩm không hợp lệ: ${item.quantity}`, 400);
        }

        const bpId = item.branch_product_id;
        let bp = null;
        let prod = null;

        if (bpId) {
            try {
                bp = await BranchProduct.findById(bpId).session(session).lean();
                if (bp) {
                    prod = await Product.findById(bp.product_id).session(session).lean();
                }
            } catch (e) {}
        }

        if (!bp && item.product_id && branchId) {
            try {
                bp = await BranchProduct.findOne({ product_id: item.product_id, branch_id: branchId }).session(session).lean();
                if (bp) {
                    prod = await Product.findById(bp.product_id).session(session).lean();
                }
            } catch (e) {}
        }

        if (!bp || !prod) {
            throw createPricingError(`Sản phẩm không tồn tại hoặc không thuộc chi nhánh đã chọn (${bpId || item.product_id || 'unknown'})`, 400);
        }

        if (branchId && normalizeBranchIdStr(bp.branch_id) !== normalizeBranchIdStr(branchId)) {
            throw createPricingError(`Sản phẩm "${prod.name || prod.product_name || bpId}" không thuộc chi nhánh đã chọn`, 400);
        }

        // Fill authoritative product metadata
        item.branch_product_id = bp._id;
        item.product_id = prod._id;
        item.category_id = prod.category_id || bp.category_id || item.category_id || null;
        item.name = prod.name || prod.product_name || item.name;
        item.product_name = item.name;
        item.product_image = prod.thumbnail || prod.image || prod.product_image || item.product_image || '';

        const pricing = await resolveProductPricing(prod, bp, branchId, { now });

        // Compute base item price from bp.price / bp.sale_price / active Hot Deal ONLY.
        // Do NOT subtract Promotion discount here so the cart-level Promotion loop below
        // applies Promotion discounts strictly ONCE (prevents double-discounting).
        const bpPrice = Math.max(0, toNumber(bp.price ?? prod.price, 0));
        const bpSalePrice = toNumber(bp.sale_price, 0);
        const branchBasePrice = (bpSalePrice > 0 && bpSalePrice < bpPrice) ? bpSalePrice : bpPrice;
        const isHotDeal = pricing.pricing_source === 'HOT_DEAL';
        const baseItemPrice = isHotDeal ? pricing.effective_price : branchBasePrice;

        item.price = baseItemPrice;
        item.base_item_price = baseItemPrice;
        item.catalog_effective_price = pricing.effective_price;
        item.original_price = pricing.original_price;
        item.discount_percent = isHotDeal
            ? pricing.discount_percent
            : (pricing.original_price > 0 ? Math.round((1 - baseItemPrice / pricing.original_price) * 100) : 0);
        item.effective_price = baseItemPrice;
        item.pricing_source = isHotDeal
            ? 'HOT_DEAL'
            : (baseItemPrice < pricing.original_price ? 'SALE_PRICE' : 'BASE_PRICE');
        item.active_hot_deal = pricing.active_hot_deal;
        item.active_promotion = pricing.active_promotion;
        item.hot_deal_id = pricing.active_hot_deal?.id || null;
        item.pricing = pricing;
    }

    const originalSubtotal = normalizedItems.reduce((sum, item) => sum + (item.price * item.quantity), 0);

    const address = options.address || options.orderAddress || options.order_address || null;
    let addressString = '';
    if (address) {
        if (typeof address === 'string') {
            addressString = address;
        } else if (typeof address === 'object') {
            addressString = address.full_address ||
                [address.street, address.ward, address.district, address.city].filter(Boolean).join(', ');
        }
    }

    let distanceKm = 0;
    let branchCoordinates = null;
    let customerCoordinates = null;
    let shippingFeeRule = null;
    let isFreeShippingThresholdMet = false;

    // Support pre-computed shippingOverride (computed outside MongoDB transaction by orderController.create)
    if (options.shippingOverride && typeof options.shippingOverride === 'object') {
        const override = options.shippingOverride;
        distanceKm = toNumber(override.distance_km, 0);
        branchCoordinates = override.branch_coordinates || null;
        customerCoordinates = override.customer_coordinates || null;
        shippingFeeRule = override.rules || null;
        const freeThreshold = toNumber(override.rules?.freeThreshold, 0);
        if (freeThreshold > 0 && originalSubtotal >= freeThreshold) {
            shippingFeeBase = 0;
            isFreeShippingThresholdMet = true;
        } else {
            shippingFeeBase = toNumber(override.base_shipping_fee ?? override.shipping_fee, shippingFeeBase);
            isFreeShippingThresholdMet = Boolean(override.free_shipping_applied && shippingFeeBase === 0);
        }
    } else if (branchId && addressString) {
        try {
            const shippingDetails = await calculateShippingDetails(branchId, addressString, originalSubtotal);
            shippingFeeBase = shippingDetails.shipping_fee;
            distanceKm = shippingDetails.distance_km;
            branchCoordinates = shippingDetails.branch_coordinates;
            customerCoordinates = shippingDetails.customer_coordinates;
            shippingFeeRule = shippingDetails.rules;
            if (shippingDetails.free_shipping_applied) {
                isFreeShippingThresholdMet = true;
            }
        } catch (err) {
            console.warn('[CheckoutTotals] Dynamic shipping fee failed, fallback to base:', err.message);
        }
    }

    const activePromotions = await Promotion.find(getActivePromotionQuery(now)).sort({ priority: -1, created_at: -1 }).session(session);
    const userUsageMap = await getPromotionUsageCountMap(activePromotions.map((p) => p._id), userId, session);

    const promotionAccumulator = new Map();
    const lineItems = [];
    const pendingGiftItems = [];
    let freeShippingApplied = isFreeShippingThresholdMet;
    let freeShippingPromoId = null;
    let maxPointsMultiplier = 1;
    let itemDiscounts = 0;

    for (const item of normalizedItems) {
        const lineSubtotal = item.price * item.quantity;
        const isHotDealItem = item.pricing_source === 'HOT_DEAL';

        const eligiblePromotions = activePromotions.filter((promo) => {
            if (!isStatusActive(promo) || !isDateWindowActive(promo, now) || !hasUsageQuota(promo)) return false;
            if (!isScopedToItem(promo, item, branchId)) return false;
            if (!meetsQuantityAndOrder(promo, item, originalSubtotal)) return false;

            const usedByUser = userUsageMap.get(toIdString(promo._id)) || 0;
            if (promo.usage_per_user && usedByUser >= toNumber(promo.usage_per_user, 1)) return false;
            return true;
        });

        const stackableDiscountPromos = [];
        let bestNonStackable = null;
        let bestNonStackableDiscount = 0;
        const appliedPromotionRefs = [];
        const appliedPromoIdsOnLine = new Set();
        let linePointsMultiplier = 1;

        for (const promo of eligiblePromotions) {
            const promoId = toIdString(promo._id);
            if (appliedPromoIdsOnLine.has(promoId)) continue;
            appliedPromoIdsOnLine.add(promoId);

            if (!promotionAccumulator.has(promoId)) {
                promotionAccumulator.set(promoId, {
                    promotion_id: promo._id,
                    title: promo.title,
                    type: promo.type,
                    badge_text: promo.badge_text,
                    discount_amount: 0,
                    affected_items: 0,
                });
            }
            const acc = promotionAccumulator.get(promoId);

            const promoType = String(promo.type || '').toLowerCase();
            const isShippingPromotion = String(promo.voucher_type || '').toLowerCase() === 'shipping';

            if (promoType === 'free_shipping' || isShippingPromotion) {
                freeShippingApplied = true;
                if (!isFreeShippingThresholdMet && (!freeShippingPromoId || freeShippingPromoId === promoId)) {
                    freeShippingPromoId = promoId;
                    acc.affected_items += 1;
                    appliedPromotionRefs.push({
                        id: promo._id,
                        title: promo.title,
                        type: promo.type,
                    });
                }
            }

            if (promoType === 'points_multiplier') {
                const multiplierVal = toNumber(promo.points_multiplier, 0) || toNumber(promo.discount_value, 0) || 1;
                if (multiplierVal > 1) {
                    linePointsMultiplier = Math.max(linePointsMultiplier, multiplierVal);
                    acc.affected_items += 1;
                    appliedPromotionRefs.push({
                        id: promo._id,
                        title: promo.title,
                        type: promo.type,
                    });
                }
            }

            if (promoType === 'bogo') {
                const buyQty = Math.max(1, toNumber(promo.min_quantity, 2));
                const giftQty = Math.max(1, toNumber(promo.gift_quantity, 1));
                const sets = Math.floor(item.quantity / buyQty);
                if (sets > 0) {
                    pendingGiftItems.push({
                        promotion_id: promoId,
                        product_id: promo.gift_product_id || item.product_id,
                        branch_product_id: item.branch_product_id,
                        name: `[Quà tặng] ${item.name}`,
                        quantity: sets * giftQty,
                        unit_price: 0,
                        total_price: 0,
                        is_gift: true,
                    });
                    acc.affected_items += 1;
                    appliedPromotionRefs.push({
                        id: promo._id,
                        title: promo.title,
                        type: promo.type,
                    });
                }
            }

            if (promoType === 'gift_item') {
                const giftQty = Math.max(1, toNumber(promo.gift_quantity, 1));
                pendingGiftItems.push({
                    promotion_id: promoId,
                    product_id: promo.gift_product_id || item.product_id,
                    branch_product_id: item.branch_product_id,
                    name: `[Quà tặng] ${promo.title || item.name}`,
                    quantity: giftQty,
                    unit_price: 0,
                    total_price: 0,
                    is_gift: true,
                });
                acc.affected_items += 1;
                appliedPromotionRefs.push({
                    id: promo._id,
                    title: promo.title,
                    type: promo.type,
                });
            }

            let discount = 0;

            if (isShippingPromotion) {
                discount = 0;
            } else if (!isHotDealItem) {
                // Apply price-discount promotion strictly once on non-HotDeal base price
                discount = calcDiscountByType(promo, lineSubtotal);
            }

            if (discount > 0) {
                if (promo.stackable) {
                    stackableDiscountPromos.push({ promo, discount });
                } else if (discount > bestNonStackableDiscount) {
                    bestNonStackableDiscount = discount;
                    bestNonStackable = { promo, discount };
                }
            }
        }

        let lineDiscount = 0;
        for (const entry of stackableDiscountPromos) {
            lineDiscount += entry.discount;
            appliedPromotionRefs.push({
                id: entry.promo._id,
                title: entry.promo.title,
                type: entry.promo.type,
            });
            const acc = promotionAccumulator.get(toIdString(entry.promo._id));
            acc.discount_amount += entry.discount;
            acc.affected_items += 1;
        }

        if (bestNonStackable) {
            lineDiscount += bestNonStackable.discount;
            appliedPromotionRefs.push({
                id: bestNonStackable.promo._id,
                title: bestNonStackable.promo.title,
                type: bestNonStackable.promo.type,
            });
            const acc = promotionAccumulator.get(toIdString(bestNonStackable.promo._id));
            acc.discount_amount += bestNonStackable.discount;
            acc.affected_items += 1;
        }

        lineDiscount = Math.min(lineSubtotal, Math.max(0, lineDiscount));
        const lineFinalTotal = Math.max(0, lineSubtotal - lineDiscount);
        const lineFinalPrice = item.quantity > 0 ? (lineFinalTotal / item.quantity) : lineFinalTotal;

        // Detect genuine price drift vs client-supplied price (allowing either base price or effective promo price)
        if (item._client_price !== null) {
            const clientP = item._client_price;
            const matchesFinal = Math.abs(clientP - lineFinalPrice) <= 0.01;
            const matchesBase = Math.abs(clientP - item.base_item_price) <= 0.01;
            const matchesCatalog = Math.abs(clientP - item.catalog_effective_price) <= 0.01;
            if (!matchesFinal && !matchesBase && !matchesCatalog) {
                priceChanged = true;
            }
        }

        itemDiscounts += lineDiscount;
        maxPointsMultiplier = Math.max(maxPointsMultiplier, Math.max(1, linePointsMultiplier));

        const resolvedPricingSource = isHotDealItem
            ? 'HOT_DEAL'
            : (lineDiscount > 0 ? 'PROMOTION' : (item.pricing_source || 'BASE_PRICE'));

        lineItems.push({
            ...item,
            original_price: item.price,
            unit_price: item.price,
            final_price: lineFinalPrice,
            effective_price: lineFinalPrice,
            total_price: lineFinalTotal,
            discount_amount: lineDiscount,
            discount_applied: lineDiscount,
            points_multiplier_applied: Math.max(1, linePointsMultiplier),
            applied_promotions: appliedPromotionRefs,
            applied_promotion: appliedPromotionRefs[0] || null,
            purchased_price: lineFinalPrice,
            original_price_at_purchase: item.original_price,
            discount_percent_at_purchase: item.original_price > 0
                ? Math.round((1 - lineFinalPrice / item.original_price) * 100)
                : item.discount_percent,
            pricing_source: resolvedPricingSource,
            pricing_source_at_purchase: resolvedPricingSource,
        });
    }

    let subtotalAfterPromotions = Math.max(0, originalSubtotal - itemDiscounts);
    let couponDiscount = 0;
    let couponApplied = null;
    let couponError = null;
    let couponPointsMultiplier = 1;

    let productVoucherDiscount = 0;
    let productVoucherApplied = null;
    let productVoucherError = null;

    let shippingVoucherDiscount = 0;
    let shippingVoucherApplied = null;
    let shippingVoucherError = null;

    // Deduplicate coupons/vouchers across couponCode, productVoucherId, shippingVoucherId by resolved _id
    const usedVoucherIds = new Set();

    const pricedCartItemsForCoupons = lineItems.map((item) => ({
        ...item,
        price: item.final_price,
        quantity: item.quantity,
    }));

    if (couponCode) {
        const couponValidation = await validateCouponForCart({
            code: couponCode,
            branchId,
            cartItems: pricedCartItemsForCoupons,
            userId,
            now,
            session,
        });

        if (!couponValidation.valid) {
            couponError = couponValidation.message;
        } else {
            const resolvedCouponId = toIdString(couponValidation.coupon._id);
            usedVoucherIds.add(resolvedCouponId);

            if (couponValidation.is_shipping_voucher) {
                const shipCalc = calcShippingVoucherDiscount(
                    couponValidation.coupon,
                    couponValidation.original_type,
                    shippingFeeBase
                );
                if (shipCalc.freeShipping) {
                    freeShippingApplied = true;
                } else {
                    shippingVoucherDiscount = Math.min(shippingFeeBase, shippingVoucherDiscount + shipCalc.discount);
                }
                couponDiscount = 0;
                couponApplied = {
                    id: couponValidation.coupon._id,
                    code: couponValidation.coupon.code,
                    title: couponValidation.coupon.title,
                    type: couponValidation.original_type,
                    discount_amount: shipCalc.freeShipping ? shippingFeeBase : shipCalc.discount,
                    ...computeCampaignLifecycle(couponValidation.coupon, {
                        limitKeys: ['total_quantity', 'usage_limit'],
                        usedKeys: ['used_count', 'claimed_count'],
                    }),
                };
            } else {
                couponDiscount = Math.min(subtotalAfterPromotions, toNumber(couponValidation.coupon_discount, 0));
                if (couponValidation.free_shipping) freeShippingApplied = true;
                couponPointsMultiplier = Math.max(1, toNumber(couponValidation.points_multiplier, 1));

                couponApplied = {
                    id: couponValidation.coupon._id,
                    code: couponValidation.coupon.code,
                    title: couponValidation.coupon.title,
                    type: couponValidation.original_type,
                    discount_amount: couponDiscount,
                    ...computeCampaignLifecycle(couponValidation.coupon, {
                        limitKeys: ['total_quantity', 'usage_limit'],
                        usedKeys: ['used_count', 'claimed_count'],
                    }),
                };
            }
        }
    }

    if (productVoucherId) {
        const productVal = await validateCouponForCart({
            voucher_id: productVoucherId,
            branchId,
            cartItems: pricedCartItemsForCoupons,
            userId,
            now,
            session,
        });
        if (!productVal.valid) {
            productVoucherError = productVal.message;
        } else {
            const resolvedId = toIdString(productVal.coupon._id);
            if (usedVoucherIds.has(resolvedId)) {
                productVoucherError = 'Mã giảm giá này đã được áp dụng.';
            } else if (productVal.is_shipping_voucher) {
                productVoucherError = 'Voucher vận chuyển không thể áp dụng vào mục giảm giá sản phẩm.';
            } else {
                usedVoucherIds.add(resolvedId);
                productVoucherDiscount = Math.min(
                    Math.max(0, subtotalAfterPromotions - couponDiscount),
                    toNumber(productVal.coupon_discount, 0)
                );
                productVoucherApplied = {
                    id: productVal.coupon._id,
                    code: productVal.coupon.code,
                    title: productVal.coupon.title,
                    type: productVal.original_type,
                    discount_amount: productVoucherDiscount,
                };
            }
        }
    }

    if (shippingVoucherId) {
        const shipVal = await validateCouponForCart({
            voucher_id: shippingVoucherId,
            branchId,
            cartItems: pricedCartItemsForCoupons,
            userId,
            now,
            session,
        });
        if (!shipVal.valid) {
            shippingVoucherError = shipVal.message;
        } else {
            const resolvedId = toIdString(shipVal.coupon._id);
            if (usedVoucherIds.has(resolvedId)) {
                shippingVoucherError = 'Mã giảm giá vận chuyển này đã được áp dụng.';
            } else if (!shipVal.is_shipping_voucher) {
                shippingVoucherError = 'Voucher này không áp dụng cho phí vận chuyển.';
            } else {
                usedVoucherIds.add(resolvedId);
                const shipCalc = calcShippingVoucherDiscount(
                    shipVal.coupon,
                    shipVal.original_type,
                    shippingFeeBase
                );
                if (shipCalc.freeShipping) {
                    freeShippingApplied = true;
                } else {
                    shippingVoucherDiscount = Math.min(shippingFeeBase, shippingVoucherDiscount + shipCalc.discount);
                }

                shippingVoucherApplied = {
                    id: shipVal.coupon._id,
                    code: shipVal.coupon.code,
                    title: shipVal.coupon.title,
                    type: shipVal.original_type,
                    discount_amount: shipCalc.freeShipping ? shippingFeeBase : shipCalc.discount,
                };
            }
        }
    }

    const subtotalAfterVouchers = Math.max(0, subtotalAfterPromotions - couponDiscount - productVoucherDiscount);
    const shippingFee = freeShippingApplied ? 0 : Math.max(0, shippingFeeBase - shippingVoucherDiscount);
    const finalTotal = Math.max(0, subtotalAfterVouchers + shippingFee);

    // Unified loyalty point earn rate: 1 point per 10,000 VND of finalTotal (matching paymentController & paymentTimeoutService)
    const basePointsEarned = Math.floor(finalTotal / 10000);
    const pointsEarned = Math.max(0, Math.floor(basePointsEarned * maxPointsMultiplier * couponPointsMultiplier));

    const promotionDiscount = itemDiscounts;
    const promotionsApplied = Array.from(promotionAccumulator.values())
        .filter((promo) => promo.affected_items > 0 || promo.discount_amount > 0)
        .sort((a, b) => toNumber(b.discount_amount, 0) - toNumber(a.discount_amount, 0));

    return {
        price_changed: priceChanged,
        original_total: originalSubtotal,
        subtotal: subtotalAfterVouchers,
        item_discounts: itemDiscounts,
        promotion_discount: promotionDiscount,
        coupon_discount: couponDiscount,
        product_voucher_discount: productVoucherDiscount,
        shipping_voucher_discount: shippingVoucherDiscount,
        discount_amount: promotionDiscount + couponDiscount + productVoucherDiscount,
        shipping_fee: shippingFee,
        free_shipping_applied: freeShippingApplied,
        final_total: finalTotal,
        total: finalTotal,
        points_earned: Math.max(0, Math.floor(pointsEarned)),
        items: lineItems,
        gift_items: mergeGiftItems(pendingGiftItems),
        promotions_applied: promotionsApplied,
        applied_promotions: promotionsApplied,
        coupon_applied: couponApplied,
        product_voucher_applied: productVoucherApplied,
        shipping_voucher_applied: shippingVoucherApplied,
        coupon_error: couponError,
        product_voucher_error: productVoucherError,
        shipping_voucher_error: shippingVoucherError,
        distance_km: distanceKm,
        branch_coordinates: branchCoordinates,
        customer_coordinates: customerCoordinates,
        shipping_fee_rule: shippingFeeRule,
        breakdown: {
            subtotal: originalSubtotal,
            item_discounts: itemDiscounts,
            promotion_discount: promotionDiscount,
            coupon_discount: couponDiscount,
            product_voucher_discount: productVoucherDiscount,
            shipping_voucher_discount: shippingVoucherDiscount,
            shipping_fee: shippingFee,
            free_shipping_applied: freeShippingApplied,
            points_earned: Math.max(0, Math.floor(pointsEarned)),
            final_total: finalTotal,
            distance_km: distanceKm,
            branch_coordinates: branchCoordinates,
            customer_coordinates: customerCoordinates,
        },
    };
}
