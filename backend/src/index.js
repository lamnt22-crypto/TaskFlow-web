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
  'NODE_ENV',
].forEach((key) => {
  if (typeof process.env[key] === 'string') {
    process.env[key] = process.env[key].trim();
  }
});

const express = require('express');
const cors = require('cors');
const cookieParser = require('cookie-parser');

// Import configurations and routes
const { ensureDatabaseReady } = require('./config/database');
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

// Create tables if they don't exist
// require('./models/schema')();

// Start Cron Jobs (Daily Email Reminders)
const cronService = require('./services/cronService');
cronService.startCron();

const PORT = process.env.PORT || 5000;

// Middlewares
const allowedOrigins = [
  'http://localhost:5173',
  'http://localhost:5174',
  process.env.FRONTEND_URL
].filter(Boolean);

app.use(cors({
  origin: function (origin, callback) {
    // allow requests with no origin (like mobile apps or curl requests)
    if (!origin) return callback(null, true);
    if (allowedOrigins.indexOf(origin) !== -1 || allowedOrigins.some(o => origin.startsWith(o))) {
      return callback(null, true);
    }
    return callback(null, true); // Allow all in production/demo to prevent CORS blocks
  },
  credentials: true
})); // Enable CORS for frontend with cookies
app.use(cookieParser()); // Parse incoming cookies
app.use(express.json()); // Parse incoming JSON requests

// OAuth Session Setup (Required by passport for OAuth strategies)
const isProd = process.env.NODE_ENV === 'production';
app.use(session({
  secret: process.env.SESSION_SECRET || 'oauth_session_super_secret',
  resave: false,
  saveUninitialized: false,
  proxy: true,
  cookie: {
    secure: isProd,
    sameSite: isProd ? 'none' : 'lax',
    maxAge: 1000 * 60 * 10 // 10 minutes session for OAuth flow
  }
}));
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
      message: 'API Endpoint Not Found'
    });
  }
  next();
});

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
