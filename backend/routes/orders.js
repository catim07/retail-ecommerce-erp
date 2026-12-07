import { Router } from 'express';
import { auth, requirePermission } from '../middlewares/auth.js';
import * as c from '../controllers/orderController.js';

const isShipperUser = (user) =>
  !!user && (String(user.role_key || '').toLowerCase() === 'shipper' || Number(user.role_id) === 6);

const isStaffOrAdminUser = (user) => {
  if (!user || isShipperUser(user)) return false;
  const roleId = Number(user.role_id);
  const roleKey = String(user.role_key || '').toLowerCase();
  if ([1, 2, 4, 5].includes(roleId)) return true;
  if (['super_admin', 'admin', 'manager', 'staff'].includes(roleKey)) return true;
  return false;
};

const allowOrderStatusUpdater = (req, res, next) => {
  if (isStaffOrAdminUser(req.user) || isShipperUser(req.user)) {
    return next();
  }
  return res.status(403).json({ success: false, message: 'Forbidden: staff, admin, or shipper access required' });
};

const allowOrderAdminOnly = (req, res, next) => {
  if (isStaffOrAdminUser(req.user)) {
    return next();
  }
  return res.status(403).json({ success: false, message: 'Forbidden: admin or staff access required' });
};

const router = Router();
router.post('/', auth, c.create);
router.post('/create-from-cart', auth, c.createFromCart);
router.get('/', auth, c.list);
router.get('/:id', auth, c.detail);
router.put('/:id/cancel', auth, c.cancel);
router.get('/:id/tracking', auth, c.tracking);
router.put('/:id/status', auth, allowOrderStatusUpdater, c.updateStatus);
router.put('/:id/tracking-number', auth, allowOrderAdminOnly, requirePermission('orders.write'), c.assignTracking);
router.post('/:id/refund', auth, allowOrderAdminOnly, requirePermission('orders.write'), c.refund);
router.post('/:id/reorder', auth, c.reorder);
router.get('/:id/invoice', auth, c.getInvoice);
export default router;
