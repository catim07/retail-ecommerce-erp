import { Router } from 'express';
import { auth, admin, requirePermission } from '../middlewares/auth.js';
import * as c from '../controllers/gamificationController.js';

const router = Router();

// User play endpoints
router.get('/campaign/active', auth, c.getActiveCampaign);
router.get('/checkin/state', auth, c.getCheckinState);
router.get('/my-logs', auth, c.getMyLogs);
router.post('/spin', auth, c.spinWheel);
router.post('/checkin', auth, c.dailyCheckin);

// Admin endpoints
router.get('/admin/campaigns', auth, admin, requirePermission('promotions.read'), c.listCampaigns);
router.post('/admin/campaigns', auth, admin, requirePermission('promotions.write'), c.createCampaign);
router.put('/admin/campaigns/:id', auth, admin, requirePermission('promotions.write'), c.updateCampaign);
router.delete('/admin/campaigns/:id', auth, admin, requirePermission('promotions.write'), c.deleteCampaign);
router.get('/admin/logs', auth, admin, requirePermission('promotions.read'), c.getLogs);
router.get('/admin/search-users', auth, admin, requirePermission('customers.read'), c.searchUsersForAdmin);
router.get('/admin/analytics/:campaign_id', auth, admin, requirePermission('promotions.read'), c.getAnalytics);
router.post('/admin/grant-spins', auth, admin, requirePermission('customers.write'), c.grantSpins);
router.get('/admin/user-spin-status', auth, admin, requirePermission('customers.read'), c.getUserSpinStatus);
router.post('/admin/unlock-user', auth, admin, requirePermission('customers.write'), c.unlockUser);
router.post('/admin/lock-user', auth, admin, requirePermission('customers.write'), c.lockUser);

export default router;
