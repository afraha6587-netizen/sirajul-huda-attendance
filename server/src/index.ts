import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import zlib from 'zlib';
import apiRouter from './routes/api';
import { ensureAdminSeeded } from './seed';

dotenv.config();

const app = express();
const PORT = process.env.PORT || 5000;

app.disable('x-powered-by');

// Basic security headers
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

// Explicit CORS Allowlist (Configured CLIENT_URL + Vercel deployments + localhost dev)
const allowedOrigins = (process.env.CLIENT_URL || '')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);

app.use(
  cors({
    origin: (origin, callback) => {
      // Allow non-browser tools (health checks, server-to-server) with no Origin header
      if (!origin) return callback(null, true);
      if (allowedOrigins.includes(origin)) return callback(null, true);
      if (origin.endsWith('.vercel.app')) return callback(null, true);
      if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return callback(null, true);
      return callback(new Error('Origin not allowed by CORS policy'));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'Accept', 'Origin'],
  })
);

app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));

// Lightweight built-in gzip compression for JSON API responses > 1 KB (faster mobile transfers)
app.use((req, res, next) => {
  const acceptEncoding = req.headers['accept-encoding'] || '';
  if (!String(acceptEncoding).includes('gzip')) return next();

  const origJson = res.json.bind(res);
  res.json = (body: any) => {
    const jsonStr = JSON.stringify(body);
    if (jsonStr.length < 1024) {
      return origJson(body);
    }
    zlib.gzip(Buffer.from(jsonStr, 'utf8'), (err, compressed) => {
      if (err) return origJson(body);
      if (!res.headersSent) {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Vary', 'Accept-Encoding');
        res.send(compressed);
      }
    });
    return res;
  };
  next();
});

// Root Welcome Route (Fixes 'Cannot GET /' in browser)
app.get('/', (_req, res) => {
  res.json({
    institution: 'Sirajul Huda College of Science and Integrated Studies, Nadapuram',
    system: 'College Attendance Management System API',
    status: 'ONLINE & HEALTHY',
    timestamp: new Date().toISOString(),
    endpoints: {
      portal: '/api/public/student-attendance',
      academicMonths: '/api/public/academic-months',
      login: '/api/auth/login',
    },
  });
});

// API Routes
app.use('/api', apiRouter);

// Health check
app.get('/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

app.listen(PORT, async () => {
  console.log(`🚀 College Attendance Server running on port ${PORT}`);
  try {
    await ensureAdminSeeded();
  } catch (err) {
    console.error('Failed to auto-seed admin on startup:', err);
  }
});
