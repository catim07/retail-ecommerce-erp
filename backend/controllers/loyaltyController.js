import { LoyaltyTransaction, LoyaltyRule } from '../models/Loyalty.js';
import User from '../models/User.js';

const isAdminStaff = (user) => {
  if (!user) return false;
  const roleId = Number(user.role_id);
  const roleKey = String(user.role_key || '').toLowerCase();
  if (roleKey === 'shipper' || roleId === 6) return false;
  return [1, 2, 4, 5].includes(roleId) || ['super_admin', 'admin', 'manager', 'staff'].includes(roleKey);
};

export const transactions = async (req, res) => {
  try {
    const filter = {};
    if (isAdminStaff(req.user) && req.query.user_id) filter.user_id = req.query.user_id;
    else if (req.userId) filter.user_id = req.userId;
    return res.json({ success: true, data: await LoyaltyTransaction.find(filter).sort('-created_at') });
  } catch (err) { return res.status(500).json({ success: false, message: err.message }); }
};

export const rules = async (req, res) => {
  try { return res.json({ success: true, data: await LoyaltyRule.find() }); }
  catch (err) { return res.status(500).json({ success: false, message: err.message }); }
};

export const updateRules = async (req, res) => {
  try {
    const { rules: rulesData } = req.body;
    if (Array.isArray(rulesData)) {
      for (const r of rulesData) {
        if (r._id) await LoyaltyRule.findByIdAndUpdate(r._id, r);
        else await LoyaltyRule.create(r);
      }
    }
    return res.json({ success: true, data: await LoyaltyRule.find() });
  } catch (err) { return res.status(500).json({ success: false, message: err.message }); }
};

export const redeemPoints = async (req, res) => {
  try {
    const { points, rewardId, rewardTitle } = req.body || {};

    if (
      typeof points === 'boolean' ||
      points === null ||
      points === undefined ||
      points === '' ||
      !Number.isInteger(Number(points)) ||
      Number(points) <= 0
    ) {
      return res.status(400).json({ success: false, message: 'Số điểm đổi phải là số nguyên dương' });
    }

    const cost = Number(points);

    // Atomic conditional point deduction prevents race-condition double redemption
    const updatedUser = await User.findOneAndUpdate(
      { _id: req.userId, lotte_points: { $gte: cost } },
      { $inc: { lotte_points: -cost } },
      { new: true }
    );

    if (!updatedUser) {
      const exists = await User.exists({ _id: req.userId });
      if (!exists) {
        return res.status(404).json({ success: false, message: 'User not found' });
      }
      return res.status(400).json({ success: false, message: 'Không đủ điểm để đổi phần thưởng này' });
    }

    // Record transaction
    await LoyaltyTransaction.create({
      user_id: updatedUser._id,
      type: 'redeem',
      points: -cost,
      source: 'reward_redeem',
      description: rewardTitle || `Đổi phần thưởng ${rewardId || ''}`.trim(),
      balance_after: updatedUser.lotte_points,
    });

    return res.json({
      success: true,
      data: {
        balance: updatedUser.lotte_points,
        redeemed: cost,
      },
      message: `Đã đổi ${cost} điểm thành công`,
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
};
