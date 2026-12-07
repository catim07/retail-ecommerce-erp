import cors from 'cors';

const devOrigins = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:3000',
];

const prodOrigins = [
  'https://lottemart-frontend.vercel.app',
];

const parseEnvOrigins = () => {
  const list = [];
  if (process.env.FRONTEND_URL) {
    list.push(process.env.FRONTEND_URL.trim());
  }
  if (process.env.CORS_ALLOWED_ORIGINS) {
    process.env.CORS_ALLOWED_ORIGINS.split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .forEach((origin) => list.push(origin));
  }
  return list;
};

/**
 * Checks if the request origin matches the allowed list.
 * In production, wildcard *.vercel.app origins are disabled; only explicitly configured origins are allowed.
 */
export const isOriginAllowed = (origin) => {
  if (!origin) return true; // Allow server-to-server or same-origin requests

  const cleanedOrigin = origin.trim();
  const isProd = process.env.NODE_ENV === 'production';

  const allowed = new Set([
    ...prodOrigins,
    ...parseEnvOrigins(),
    ...(isProd ? [] : devOrigins),
  ]);

  if (allowed.has(cleanedOrigin)) return true;

  // Allow *.vercel.app preview deployments ONLY outside production
  if (!isProd) {
    const vercelPattern = /^https?:\/\/(?:[a-zA-Z0-9-]+\.)*vercel\.app$/;
    if (vercelPattern.test(cleanedOrigin)) return true;
  }

  return false;
};

export const corsOptions = {
  origin: (origin, callback) => {
    if (isOriginAllowed(origin)) {
      callback(null, true);
    } else {
      callback(null, false);
    }
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'Accept-Language', 'X-Language', 'Cache-Control', 'Pragma', 'Expires'],
};

export default () => cors(corsOptions);
