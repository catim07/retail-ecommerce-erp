import jwt from 'jsonwebtoken';
import User from '../models/User.js';
import { ensureRbacSeed, getPermissionsForUser, isSuperAdmin, resolveUserRoleKey } from '../services/rbacService.js';
import { logActivity } from '../services/auditService.js';

let rbacSeeded = false;

const ADMIN_PANEL_ROLES = new Set(['super_admin', 'admin', 'manager', 'staff']);

export const isUserAccountActive = (user) => {
  if (!user) return false;
  if (user.is_active === false) return false;
  const status = String(user.status || '').toUpperCase();
  if (status === 'LOCKED' || status === 'INACTIVE') return false;
  return true;
};

const ensureSeeded = async () => {
  if (!rbacSeeded) {
    await ensureRbacSeed();
    rbacSeeded = true;
  }
};

export const auth = async (req, res, next) => {
  try {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      return res.status(401).json({ success: false, message: 'Unauthorized: missing token' });
    }
    const token = header.split(' ')[1];
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const user = await User.findById(decoded.id).select('-password_hash -refresh_token');
    if (!user) {
      return res.status(401).json({ success: false, message: 'Unauthorized: invalid token' });
    }
    if (!isUserAccountActive(user)) {
      return res.status(403).json({ success: false, message: 'Tài khoản đã bị khóa hoặc vô hiệu hóa' });
    }
    req.user = user;
    req.userId = user._id;
    next();
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      return res.status(401).json({ success: false, message: 'Token expired' });
    }
    return res.status(401).json({ success: false, message: 'Unauthorized' });
  }
};

export const optionalAuth = async (req, res, next) => {
  try {
    const header = req.headers.authorization;
    if (header && header.startsWith('Bearer ')) {
      const token = header.split(' ')[1];
      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      const user = await User.findById(decoded.id).select('-password_hash -refresh_token');
      if (isUserAccountActive(user)) {
        req.user = user;
        req.userId = user._id;
      }
    }
  } catch {}
  next();
};

export const admin = (req, res, next) => {
  const roleKey = resolveUserRoleKey(req.user);
  if (!req.user || !ADMIN_PANEL_ROLES.has(roleKey)) {
    return res.status(403).json({ success: false, message: 'Forbidden: admin access required' });
  }
  next();
};

export const requireRoles = (...allowedRoles) => {
  const allowed = new Set(allowedRoles.flat().map((r) => String(r).toLowerCase()));
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ success: false, message: 'Unauthorized' });
    }
    const roleKey = String(resolveUserRoleKey(req.user)).toLowerCase();
    if (!allowed.has(roleKey)) {
      return res.status(403).json({ success: false, message: 'Forbidden: insufficient role' });
    }
    return next();
  };
};

export const requireAdminOnly = requireRoles('super_admin', 'admin');

export const requirePermission = (permissionKey) => {
  return async (req, res, next) => {
    try {
      if (!req.user) {
        return res.status(401).json({ success: false, message: 'Unauthorized' });
      }

      await ensureSeeded();

      if (isSuperAdmin(req.user)) {
        return next();
      }

      const permissions = await getPermissionsForUser(req.user);
      req.user.permissions = permissions;

      const wildcardKey = `${String(permissionKey).split('.')[0]}.*`;
      if (permissions.includes(permissionKey) || permissions.includes(wildcardKey) || permissions.includes('*')) {
        return next();
      }

      return res.status(403).json({
        success: false,
        message: `Forbidden: missing permission ${permissionKey}`,
      });
    } catch (err) {
      return res.status(500).json({ success: false, message: err.message || 'Permission check failed' });
    }
  };
};

/**
 * Middleware that restricts access to super_admin role ONLY.
 * Logs unauthorized access attempts for audit trail.
 */
export const requireSuperAdmin = async (req, res, next) => {
  try {
    if (!req.user) {
      return res.status(401).json({ success: false, message: 'Unauthorized' });
    }

    if (isSuperAdmin(req.user)) {
      return next();
    }

    // Log the unauthorized access attempt
    try {
      await logActivity({
        userId: req.userId,
        userName: req.user?.full_name || req.user?.username || 'Unknown',
        action: 'ACCESS_DENIED',
        entity: 'roles_permissions',
        entityId: null,
        details: {
          attempted_path: req.originalUrl,
          method: req.method,
          role_id: req.user.role_id,
          role_key: req.user.role_key,
        },
        ip: req.ip,
      });
    } catch (_auditErr) {
      // Audit logging should never block the response
    }

    return res.status(403).json({
      success: false,
      message: 'Forbidden: super admin access required',
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message || 'Super admin check failed' });
  }
};

