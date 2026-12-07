import Review from '../models/Review.js';
import { paginateMeta } from '../utils/helpers.js';
import { resolveUserRoleKey } from '../services/rbacService.js';
import { escapeRegex } from '../utils/regex.js';

const REVIEW_READ_ROLES = new Set(['super_admin', 'admin', 'manager', 'staff']);
const REVIEW_WRITE_ROLES = new Set(['super_admin', 'admin']);
const ALLOWED_SORT_FIELDS = new Set(['created_at', 'updated_at', 'rating', 'helpful_count']);

const isReviewAdminReader = (user) => Boolean(user && REVIEW_READ_ROLES.has(resolveUserRoleKey(user)));
const isReviewModerator = (user) => Boolean(user && REVIEW_WRITE_ROLES.has(resolveUserRoleKey(user)));

export const list = async (req, res) => {
  try {
    const { page = 1, limit = 20, product_id, status, order_id } = req.query;
    const filter = {};
    if (product_id) filter.product_id = product_id;
    if (order_id) filter.order_id = order_id;

    // Admin staff with review read access can query any user; customers and shippers see only their own (unless browsing product reviews)
    if (isReviewAdminReader(req.user)) {
      if (req.query.user_id) filter.user_id = req.query.user_id;
    } else {
      if (!product_id) {
        filter.user_id = req.userId;
      }
    }

    // Search Support (escaped against ReDoS)
    if (req.query.search) {
      const safeSearch = escapeRegex(req.query.search);
      filter.$or = [
        { title: { $regex: safeSearch, $options: 'i' } },
        { content: { $regex: safeSearch, $options: 'i' } },
        { user_name: { $regex: safeSearch, $options: 'i' } }
      ];
    }

    if (status) filter.status = status;
    const p = Math.max(1, parseInt(page));
    const l = Math.min(100, Math.max(1, parseInt(limit)));

    // Allowlisted Sort logic
    const sortBy = ALLOWED_SORT_FIELDS.has(String(req.query.sortBy || '')) ? String(req.query.sortBy) : 'created_at';
    const sort = { [sortBy]: req.query.sortOrder === 'asc' ? 1 : -1 };
    
    const total = await Review.countDocuments(filter);
    const rawData = await Review.find(filter).sort(sort).skip((p - 1) * l).limit(l).lean();
    
    // Populate product name and image for each review
    const productIds = [...new Set(rawData.map(r => r.product_id).filter(Boolean))];
    let productMap = {};
    if (productIds.length > 0) {
      const mongoose = (await import('mongoose')).default;
      const Product = mongoose.model('Product');
      const productIdStrings = productIds.map(id => String(id));
      const validIds = productIdStrings.filter(id => mongoose.Types.ObjectId.isValid(id));
      const legacyIds = productIdStrings.filter(id => !mongoose.Types.ObjectId.isValid(id));

      const orFilters = [];
      if (validIds.length > 0) {
        orFilters.push({ _id: { $in: validIds } });
      }
      if (legacyIds.length > 0) {
        orFilters.push({ master_id: { $in: legacyIds } });
        orFilters.push({ sku: { $in: legacyIds } });
        orFilters.push({ barcode: { $in: legacyIds } });
      }

      if (orFilters.length > 0) {
        const products = await Product.find({ $or: orFilters })
          .select('name images thumbnail master_id sku barcode')
          .lean();

        for (const prod of products) {
          if (prod._id) productMap[String(prod._id)] = prod;
          if (prod.master_id) productMap[String(prod.master_id)] = prod;
          if (prod.sku) productMap[String(prod.sku)] = prod;
          if (prod.barcode) productMap[String(prod.barcode)] = prod;
        }
      }
    }

    const data = rawData.map(r => {
      const prod = r.product_id ? productMap[String(r.product_id)] : null;
      return {
        ...r,
        id: r._id,
        product_name: r.product_name || prod?.name || '',
        product_image: prod?.images?.[0] || prod?.thumbnail || '',
      };
    });

    return res.json({ success: true, data, meta: paginateMeta(total, { page: p, limit: l }) });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// GET /api/reviews/stats
export const stats = async (req, res) => {
  try {
    const total = await Review.countDocuments();
    const published = await Review.countDocuments({ status: 'published' });
    const pending = await Review.countDocuments({ status: 'pending' });
    const flagged = await Review.countDocuments({ status: 'flagged' }) + await Review.countDocuments({ status: 'reported' });
    
    const ratingAggregate = await Review.aggregate([
      { $match: { status: { $in: ['published', 'active'] } } },
      { $group: { _id: null, avgRating: { $avg: '$rating' }, count: { $sum: 1 } } }
    ]);
    const avgRating = ratingAggregate.length > 0 ? ratingAggregate[0].avgRating.toFixed(1) : 0;
    
    return res.json({ success: true, data: { total, published, pending, flagged, avgRating } });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// GET /api/products/:productId/reviews (mounted in products route)
// Note: Product router uses /:id/reviews (param = 'id'),
//       Top-level alias uses /:productId/reviews (param = 'productId').
//       We accept both to ensure compatibility.
export const forProduct = async (req, res) => {
  try {
    const productId = req.params.productId || req.params.id;
    if (!productId) {
      return res.status(400).json({ success: false, message: 'Missing product identifier' });
    }
    const filter = { product_id: productId };
    
    if (req.userId) {
      filter.$or = [
        { status: { $in: ['active', 'published', 'approved'] } },
        { user_id: req.userId }
      ];
    } else {
      filter.status = { $in: ['active', 'published', 'approved'] };
    }
    
    const data = await Review.find(filter).sort('-created_at');
    return res.json({ success: true, data });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// POST /api/products/:productId/reviews
// Note: Same param compatibility as forProduct — accept both :id and :productId.
export const create = async (req, res) => {
  try {
    if (!req.userId || !req.user) {
      return res.status(401).json({ success: false, message: 'Unauthorized' });
    }
    const productId = req.params.productId || req.params.id || req.body.product_id;
    if (!productId) {
      return res.status(400).json({ success: false, message: 'Missing product_id' });
    }
    const rating = Number(req.body?.rating);
    if (!Number.isFinite(rating) || rating < 1 || rating > 5) {
      return res.status(400).json({ success: false, message: 'Đánh giá phải là số từ 1 đến 5 sao' });
    }

    // Always set user_id from authenticated user to prevent spoofing
    const userId = req.userId;

    const images = Array.isArray(req.body?.images)
      ? req.body.images.filter(Boolean).map((img) => String(img)).slice(0, 5)
      : [];

    const review = await Review.create({
      product_id: productId,
      product_name: req.body.product_name ? String(req.body.product_name).slice(0, 200) : '',
      branch_id: req.body.branch_id || null,
      branch_name: req.body.branch_name ? String(req.body.branch_name).slice(0, 200) : '',
      order_id: req.body.order_id || null,
      rating,
      title: req.body.title ? String(req.body.title).slice(0, 200) : '',
      content: String(req.body.content || req.body.comment || '').slice(0, 5000),
      images,
      user_id: userId,
      user_name: req.user?.full_name || req.user?.username || 'Khach hang',
      user_avatar: req.user?.avatar || null,
    });
    return res.status(201).json({ success: true, data: review, message: 'Đánh giá thành công' });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// PUT /api/reviews/:id
export const update = async (req, res) => {
  try {
    const review = await Review.findById(req.params.id);
    if (!review) return res.status(404).json({ success: false, message: 'Review not found' });
    const isMod = isReviewModerator(req.user);
    if (!isMod && String(review.user_id) !== String(req.userId)) {
      return res.status(403).json({ success: false, message: 'Forbidden' });
    }

    const updates = {};
    if (req.body.rating !== undefined) {
      const rating = Number(req.body.rating);
      if (!Number.isFinite(rating) || rating < 1 || rating > 5) {
        return res.status(400).json({ success: false, message: 'Đánh giá phải là số từ 1 đến 5 sao' });
      }
      updates.rating = rating;
    }
    if (req.body.title !== undefined) updates.title = String(req.body.title).slice(0, 200);
    if (req.body.content !== undefined || req.body.comment !== undefined) {
      updates.content = String(req.body.content ?? req.body.comment ?? '').slice(0, 5000);
    }
    if (Array.isArray(req.body.images)) {
      updates.images = req.body.images.filter(Boolean).map((img) => String(img)).slice(0, 5);
    }

    if (isMod) {
      if (req.body.status !== undefined) updates.status = req.body.status;
      if (req.body.is_featured !== undefined) updates.is_featured = Boolean(req.body.is_featured);
      if (req.body.is_hidden !== undefined) updates.is_hidden = Boolean(req.body.is_hidden);
      if (req.body.moderation_reason !== undefined) updates.moderation_reason = String(req.body.moderation_reason);
      if (req.body.admin_notes !== undefined) updates.admin_notes = String(req.body.admin_notes);
    }

    const updated = await Review.findByIdAndUpdate(req.params.id, { $set: updates }, { new: true });
    return res.json({ success: true, data: updated });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// DELETE /api/reviews/:id
export const remove = async (req, res) => {
  try {
    const review = await Review.findById(req.params.id);
    if (!review) return res.status(404).json({ success: false, message: 'Review not found' });
    if (!isReviewModerator(req.user) && String(review.user_id) !== String(req.userId)) {
      return res.status(403).json({ success: false, message: 'Forbidden' });
    }
    await Review.findByIdAndDelete(req.params.id);
    return res.json({ success: true, message: 'Đã xóa đánh giá' });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// POST /api/reviews/:id/reply
export const reply = async (req, res) => {
  try {
    const review = await Review.findById(req.params.id);
    if (!review) return res.status(404).json({ success: false, message: 'Review not found' });
    const content = String(req.body.content || req.body.text || '').trim();
    if (!content) {
      return res.status(400).json({ success: false, message: 'Reply content is required' });
    }
    review.reply = { 
      content, 
      admin_name: req.body.admin_name || req.user?.username || 'Admin', 
      admin_id: req.userId,
      replied_at: new Date() 
    };
    await review.save();
    return res.json({ success: true, data: review, message: 'Đã phản hồi' });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};

// PUT /api/reviews/:id/status
export const updateStatus = async (req, res) => {
  try {
    const rv = await Review.findByIdAndUpdate(req.params.id, { 
      status: req.body.status, 
      moderation_reason: req.body.moderation_reason || '',
      admin_notes: req.body.admin_notes || ''
    }, { new: true });
    return res.json({ success: true, data: rv, message: 'Cập nhật trạng thái thành công' });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};
