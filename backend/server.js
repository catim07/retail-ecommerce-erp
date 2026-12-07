import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import http from 'http';
import express from 'express';
import connectDB from './config/db.js';
import { Server } from 'socket.io';
import jwt from 'jsonwebtoken';
import { isOriginAllowed } from './config/cors.js';
import User from './models/User.js';
import SupportTicket from './models/SupportTicket.js';
import { isUserAccountActive } from './middlewares/auth.js';
import { resolveUserRoleKey } from './services/rbacService.js';

import mongoose from 'mongoose';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Environment Selection
const envFile = process.env.NODE_ENV === 'production' ? '.env.production' : 
                process.env.NODE_ENV === 'development' ? '.env.development' : '.env';
dotenv.config({ path: path.resolve(__dirname, envFile) });

const requiredEnvs = ['MONGODB_URI', 'JWT_SECRET'];
const missingEnvs = requiredEnvs.filter(e => !process.env[e]);
if (missingEnvs.length > 0) {
  console.error(`[startup] ❌ Fatal: Missing required environment variables: ${missingEnvs.join(', ')}`);
  process.exit(1);
}

const PORT = process.env.PORT || 3001;

const start = async () => {
  console.log('[startup] Loading environment variables...');
  console.log(`[startup] PORT=${PORT} | FRONTEND_URL=${process.env.FRONTEND_URL || 'http://localhost:5173'} | MONGODB_URI=${process.env.MONGODB_URI ? 'set' : 'missing'}`);
  console.log('[AI] OPENROUTER_API_KEY exists:', !!process.env.OPENROUTER_API_KEY);
  console.log('[AI] GEMINI_RECIPE_KEY exists:', !!process.env.GEMINI_RECIPE_KEY);

  let app;
  try {
    console.log('[startup] Importing app routes...');
    const appModule = await import('./app.js');
    app = appModule.default;
    console.log('[startup] App routes imported successfully.');
  } catch (err) {
    console.error('[startup] Failed to import app routes:', err);
    app = express();
    app.use(express.json());
    app.get('/api/health', (req, res) => {
      res.status(500).json({
        success: false,
        message: 'Server started in degraded mode (route import failed).',
        error: err?.message || 'Unknown route import error',
      });
    });
  }

  console.log('[startup] Connecting MongoDB...');
  const mongoConnected = await connectDB();
  if (!mongoConnected) {
    console.warn('[startup] MongoDB is not connected. Server will continue in degraded mode.');
  }

  console.log('[startup] Initializing Queue Service...');
  try {
    const { initQueueService } = await import('./services/queueService.js');
    await initQueueService();
  } catch (err) {
    console.warn('[startup] Queue Service initialization failed:', err.message);
  }

  console.log('[startup] Creating HTTP server...');
  const server = http.createServer(app);

  console.log('[startup] Attaching Socket.IO...');
  try {
    const io = new Server(server, {
      cors: {
        origin: (origin, callback) => {
          if (isOriginAllowed(origin)) {
            callback(null, true);
          } else {
            callback(null, false);
          }
        },
        methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
        allowedHeaders: ['Content-Type', 'Authorization', 'Accept-Language', 'X-Language', 'Cache-Control', 'Pragma', 'Expires'],
        credentials: true,
      },
    });

    global.io = io; // Make io globally accessible without cyclic imports
    app.set('io', io);

    // Socket.IO JWT Authentication Middleware
    const ADMIN_SOCKET_ROLES = new Set(['super_admin', 'admin', 'manager', 'staff']);
    io.use(async (socket, next) => {
      try {
        const authHeader = socket.handshake.headers?.authorization;
        const headerToken = authHeader && authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
        const token = socket.handshake.auth?.token || headerToken;
        if (!token) {
          return next(new Error('Unauthorized: missing token'));
        }
        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        if (!decoded?.id) {
          return next(new Error('Unauthorized: invalid token'));
        }
        const user = await User.findById(decoded.id).select('_id role_id role_key is_active status full_name username avatar');
        if (!user || !isUserAccountActive(user)) {
          return next(new Error('Forbidden: account inactive or locked'));
        }
        socket.userId = String(user._id);
        socket.userRole = resolveUserRoleKey(user);
        socket.user = user;
        return next();
      } catch (_err) {
        return next(new Error('Unauthorized: invalid or expired token'));
      }
    });

    // Import Family Cart socket handler
    const { handleFamilyCartSocket } = await import('./services/familyCartSocket.js');

    io.on('connection', (socket) => {
      const isSocketAdmin = ADMIN_SOCKET_ROLES.has(socket.userRole);

      socket.on('join_user', (requestedUserId) => {
        const targetUserId = (isSocketAdmin && requestedUserId) ? String(requestedUserId) : socket.userId;
        if (targetUserId) {
          socket.join(`user_${targetUserId}`);
          console.log(`Socket ${socket.id} joined user_${targetUserId}`);
        }
      });

      socket.on('join_ticket', async (ticketId) => {
        try {
          if (!ticketId || !mongoose.isValidObjectId(String(ticketId))) return;
          const ticket = await SupportTicket.findById(ticketId).select('user_id').lean();
          if (!ticket) return;
          if (!isSocketAdmin && String(ticket.user_id) !== String(socket.userId)) {
            return;
          }
          socket.join(String(ticket._id));
        } catch (ticketErr) {
          console.error('[Socket] join_ticket error:', ticketErr.message);
        }
      });

      socket.on('leave_ticket', (ticketId) => {
        if (ticketId) {
          socket.leave(String(ticketId));
        }
      });

      // Handle family cart events
      handleFamilyCartSocket(io, socket);
    });

    console.log('[startup] Socket.IO attached successfully.');
  } catch (err) {
    console.error('[startup] Socket.IO initialization failed:', err);
  }

  server.on('error', (err) => {
    if (err && err.code === 'EADDRINUSE') {
      console.error(`[startup] Port ${PORT} is already in use.`);
      return;
    }
    console.error('[startup] HTTP server error:', err);
  });

  console.log('[startup] Starting HTTP listener...');
  const activeServer = server.listen(PORT, () => {
    console.log(`Lotte Mart API running on http://localhost:${PORT} in ${process.env.NODE_ENV || 'development'} mode`);
    console.log(`[startup] Server status: app=${app ? 'loaded' : 'fallback'} | mongo=${mongoConnected ? 'connected' : 'disconnected'} | socket=initialized`);
  });

  // Graceful Shutdown
  const shutdown = async (signal) => {
    console.log(`\n[startup] Received ${signal}. Closing HTTP server...`);
    activeServer.close(async () => {
      console.log('[startup] HTTP server closed.');
      if (mongoose.connection.readyState === 1) {
        await mongoose.connection.close(false);
        console.log('[startup] MongoDB connection closed safely.');
      }
      process.exit(0);
    });

    // Force close after 10s
    setTimeout(() => {
      console.error('[startup] ❌ Could not close connections in time, forcefully shutting down');
      process.exit(1);
    }, 10000);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
};

start().catch((err) => {
  console.error('[startup] Fatal startup error:', err);
});
// Trigger watch reload to connect DB


