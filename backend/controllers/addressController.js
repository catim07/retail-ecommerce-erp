import Address from '../models/Address.js';
import { resolveUserRoleKey } from '../services/rbacService.js';

const ADMIN_STAFF_ROLES = new Set(['super_admin', 'admin']);
const isAdminStaff = (user) => Boolean(user && ADMIN_STAFF_ROLES.has(resolveUserRoleKey(user)));

const ADDRESS_ALLOWED_FIELDS = [
  'name',
  'phone',
  'street',
  'ward',
  'district',
  'city',
  'full_address',
  'is_default',
  'label',
];

const pickAddressFields = (body = {}) => {
  const out = {};
  for (const field of ADDRESS_ALLOWED_FIELDS) {
    if (body[field] !== undefined) out[field] = body[field];
  }
  return out;
};

export const list = async (req, res) => {
  try {
    const userId = (isAdminStaff(req.user) && req.query.user_id) ? req.query.user_id : req.userId;
    const data = await Address.find({ $or: [{ user_id: userId }, { user_id: String(userId) }] }).sort('-is_default');
    return res.json({ success: true, data });
  } catch (err) { return res.status(500).json({ success: false, message: err.message }); }
};

export const create = async (req, res) => {
  try {
    const userId = (isAdminStaff(req.user) && req.body.user_id) ? req.body.user_id : req.userId;
    const payload = pickAddressFields(req.body);
    if (payload.is_default) {
      await Address.updateMany({ $or: [{ user_id: userId }, { user_id: String(userId) }] }, { is_default: false });
    }
    const addr = await Address.create({ ...payload, user_id: String(userId) });
    return res.status(201).json({ success: true, data: addr, message: 'Thêm địa chỉ thành công' });
  } catch (err) { return res.status(500).json({ success: false, message: err.message }); }
};

export const update = async (req, res) => {
  try {
    const addr = await Address.findById(req.params.id);
    if (!addr) return res.status(404).json({ success: false, message: 'Address not found' });
    if (!isAdminStaff(req.user) && String(addr.user_id) !== String(req.userId)) {
      return res.status(403).json({ success: false, message: 'Forbidden' });
    }

    const updates = pickAddressFields(req.body);
    if (updates.is_default) {
      await Address.updateMany({ $or: [{ user_id: addr.user_id }, { user_id: String(addr.user_id) }] }, { is_default: false });
    }
    const updated = await Address.findByIdAndUpdate(req.params.id, { $set: updates }, { new: true });
    return res.json({ success: true, data: updated });
  } catch (err) { return res.status(500).json({ success: false, message: err.message }); }
};

export const remove = async (req, res) => {
  try {
    const addr = await Address.findById(req.params.id);
    if (!addr) return res.status(404).json({ success: false, message: 'Address not found' });
    if (!isAdminStaff(req.user) && String(addr.user_id) !== String(req.userId)) {
      return res.status(403).json({ success: false, message: 'Forbidden' });
    }
    await Address.findByIdAndDelete(req.params.id);
    return res.json({ success: true, message: 'Đã xóa địa chỉ' });
  } catch (err) { return res.status(500).json({ success: false, message: err.message }); }
};

export const setDefault = async (req, res) => {
  try {
    const addr = await Address.findById(req.params.id);
    if (!addr) return res.status(404).json({ success: false, message: 'Address not found' });
    if (!isAdminStaff(req.user) && String(addr.user_id) !== String(req.userId)) {
      return res.status(403).json({ success: false, message: 'Forbidden' });
    }
    await Address.updateMany({ $or: [{ user_id: addr.user_id }, { user_id: String(addr.user_id) }] }, { is_default: false });
    addr.is_default = true;
    await addr.save();
    return res.json({ success: true, data: addr });
  } catch (err) { return res.status(500).json({ success: false, message: err.message }); }
};
