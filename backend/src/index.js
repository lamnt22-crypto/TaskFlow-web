require('dotenv').config();

// Sanitize environment variables against accidental trailing newlines/spaces (e.g. from cloud dashboards)
[
  'FRONTEND_URL',
  'BACKEND_URL',
  'DATABASE_URL',
  'GOOGLE_CLIENT_ID',
  'GOOGLE_CLIENT_SECRET',
  'GITHUB_CLIENT_ID',
  'GITHUB_CLIENT_SECRET',
  'GEMINI_API_KEY',
  'GEMINI_API_KEYS',
  'GEMINI_MODEL',
  'GROQ_API_KEY',
  'GROQ_MODEL',
  'GITHUB_MODELS_TOKEN',
  'GITHUB_MODELS_ENDPOINT',
  'GITHUB_MODELS_MODEL',
  'COHERE_API_KEY',
  'COHERE_MODEL',
  'MISTRAL_API_KEY',
  'MISTRAL_ENDPOINT',
  'MISTRAL_MODEL',
  'CLOUDFLARE_API_TOKEN',
  'CLOUDFLARE_ACCOUNT_ID',
  'CLOUDFLARE_MODEL',
  'DEEPINFRA_API_KEY',
  'DEEPINFRA_ENDPOINT',
  'DEEPINFRA_MODEL',
  'HUGGINGFACE_API_KEY',
  'HUGGINGFACE_ENDPOINT',
  'HUGGINGFACE_MODEL',
  'VOYAGE_API_KEY',
  'VOYAGE_API_KEYS',
  'VOYAGE_MODEL',
  'JWT_ACCESS_SECRET',
  'JWT_ACCESS_EXPIRES_IN',
  'JWT_REFRESH_SECRET',
  'JWT_REFRESH_EXPIRES_IN',
  'SESSION_SECRET',
  'SENTRY_DSN',
  'NODE_ENV',
].forEach((key) => {
  if (typeof process.env[key] === 'string') {
    process.env[key] = process.env[key].trim();
  }
});

const Sentry = require('@sentry/node');
const sentryDsn = process.env.SENTRY_DSN;
if (sentryDsn) {
  Sentry.init({
    dsn: sentryDsn,
    environment: process.env.NODE_ENV || 'development',
    tracesSampleRate: 0.1,
  });
}

const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const compression = require('compression');
const cookieParser = require('cookie-parser');

// Import configurations and routes
const { ensureDatabaseReady } = require('./config/database');
const { globalLimiter, authLimiter } = require('./middlewares/rateLimiter');
const healthRoutes = require('./routes/health');
const authRoutes = require('./routes/authRoutes');
const categoryRoutes = require('./routes/categoryRoutes');
const taskRoutes = require('./routes/taskRoutes');
const userRoutes = require('./routes/userRoutes');
const aiRoutes = require('./routes/aiRoutes');
const gamificationRoutes = require('./routes/gamificationRoutes');
const oauthRoutes = require('./routes/oauthRoutes');
const errorHandler = require('./middlewares/errorHandler');

// OAuth dependencies
const session = require('express-session');
const passport = require('./config/passport');

const app = express();

// Trust reverse proxy (required on Render/Vercel so req.protocol === 'https' and secure cookies work)
app.set('trust proxy', 1);

// Start Cron Jobs (Daily Email Reminders)
const cronService = require('./services/cronService');
cronService.startCron();

const PORT = process.env.PORT || 5000;
const isProd = process.env.NODE_ENV === 'production';

// Security HTTP Headers
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "'unsafe-inline'", 'https://apis.google.com'],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'https://lh3.googleusercontent.com', 'https://avatars.githubusercontent.com'],
        connectSrc: ["'self'", process.env.BACKEND_URL, process.env.FRONTEND_URL].filter(Boolean),
      },
    },
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    crossOriginEmbedderPolicy: false,
  }),
);

// Gzip compression for JSON/text responses (never buffer SSE streams)
app.use(
  compression({
    threshold: 1024,
    filter: (req, res) => {
      if (req.path.includes('/chat/stream') || req.headers.accept === 'text/event-stream') {
        return false;
      }
      return compression.filter(req, res);
    },
  }),
);

// Strict CORS whitelist (localhost dev, configured FRONTEND_URL, and TaskFlow Vercel deployments)
const allowedOrigins = [
  'http://localhost:5173',
  'http://localhost:5174',
  'https://task-flow-web-self.vercel.app',
  process.env.FRONTEND_URL,
]
  .filter(Boolean)
  .map((o) => o.replace(/\/+$/, ''));

const isAllowedOrigin = (origin) => {
  if (!origin) return true; // Mobile apps, server-to-server, curl, or OAuth redirects
  const normalized = origin.replace(/\/+$/, '');
  if (allowedOrigins.includes(normalized)) return true;
  if (/^https:\/\/task-flow[a-z0-9-]*\.vercel\.app$/i.test(normalized)) return true;
  return !isProd;
};

app.use(
  cors({
    origin: function (origin, callback) {
      if (isAllowedOrigin(origin)) {
        return callback(null, true);
      }
      const err = new Error('Not allowed by CORS');
      err.statusCode = 403;
      return callback(err);
    },
    credentials: true,
  }),
);

app.use(cookieParser());
app.use(express.json({ limit: '2mb' }));

// Global & Auth Rate Limiters
app.use('/api/', globalLimiter);
app.use('/api/auth/login', authLimiter);
app.use('/api/auth/register', authLimiter);
app.use('/api/auth/firebase-login', authLimiter);

// OAuth Session Setup (Required by passport for OAuth strategies)
app.use(
  session({
    secret: process.env.SESSION_SECRET || 'oauth_session_super_secret',
    resave: false,
    saveUninitialized: false,
    proxy: true,
    cookie: {
      secure: isProd,
      sameSite: isProd ? 'none' : 'lax',
      maxAge: 1000 * 60 * 10, // 10 minutes session for OAuth flow
    },
  }),
);
app.use(passport.initialize());
app.use(passport.session());

// API Routes
app.use('/api/health', healthRoutes);
app.use('/public', express.static('public'));
app.use('/api/auth', authRoutes);
app.use('/api/categories', categoryRoutes);
app.use('/api/tasks', taskRoutes);
app.use('/api/users', userRoutes);
app.use('/api/ai', aiRoutes);
app.use('/api/gamification', gamificationRoutes);
app.use('/api/oauth', oauthRoutes);

// 404 Route Handler for undefined API routes
app.use((req, res, next) => {
  if (req.originalUrl.startsWith('/api/')) {
    return res.status(404).json({
      success: false,
      message: 'API Endpoint Not Found',
    });
  }
  next();
});

// Optional Sentry Express Error Handler
if (sentryDsn) {
  app.use(Sentry.expressErrorHandler());
}

// Centralized Error Handling Middleware (must be registered last)
app.use(errorHandler);

// Start Server
app.listen(PORT, () => {
  console.log(`🚀 Server running on port ${PORT}`);
  // Initialize PostgreSQL connection & schema
  ensureDatabaseReady().catch(() => {
    console.warn('⚠️ Server started, but database is not connected. Health check will fail.');
  });
});
