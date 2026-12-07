import express from 'express';
import * as promotionController from '../controllers/promotionController.js';
import { auth, admin, optionalAuth, requirePermission } from '../middlewares/auth.js';

const router = express.Router();

router.get('/', optionalAuth, promotionController.list);
router.get('/my-wallet', auth, promotionController.myWallet);
router.get('/claims', auth, admin, requirePermission('promotions.read'), promotionController.claims);
router.post('/bulk-expiring', auth, admin, requirePermission('promotions.write'), promotionController.bulkCreateExpiringPromotions);
router.get('/applicable', optionalAuth, promotionController.applicable);
router.post('/calculate', optionalAuth, promotionController.calculate);
router.post('/:id/claim', auth, promotionController.claim);
router.get('/:id/usage', auth, admin, requirePermission('promotions.read'), promotionController.usage);
router.get('/:id', promotionController.detail);

// Admin Routes
router.post('/', auth, admin, requirePermission('promotions.write'), promotionController.create);
router.put('/:id', auth, admin, requirePermission('promotions.write'), promotionController.update);
router.delete('/:id', auth, admin, requirePermission('promotions.write'), promotionController.remove);
router.post('/:id/activate', auth, admin, requirePermission('promotions.write'), promotionController.activate);
router.post('/:id/pause', auth, admin, requirePermission('promotions.write'), promotionController.pause);

export default router;
