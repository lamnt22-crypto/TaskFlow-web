const rateLimit = require('express-rate-limit');
const { ipKeyGenerator } = rateLimit;

/**
 * Global API rate limit: protects Render instance against abuse/DDoS bursts
 * while keeping normal multi-user testing unconstrained (skip health probes).
 */
const globalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 600,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => req.path === '/health' || req.originalUrl === '/api/health',
  message: {
    success: false,
    message: 'Quá nhiều yêu cầu từ địa chỉ này. Vui lòng thử lại sau ít phút.',
  },
});

/**
 * Strict limiter for credential login & registration to stop brute-force attacks.
 */
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Quá nhiều lần thử đăng nhập/đăng ký. Vui lòng chờ 15 phút trước khi thử lại.',
  },
});

/**
 * Per-user AI rate limit (mounted after authMiddleware so req.user is populated).
 */
const aiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => {
    const uid = req.user?.userId || req.user?.id;
    return uid ? `user:${uid}` : ipKeyGenerator(req.ip);
  },
  message: {
    success: false,
    message: 'AI đang xử lý quá nhiều yêu cầu. Vui lòng chờ 1 phút rồi thử lại.',
  },
});

module.exports = {
  globalLimiter,
  authLimiter,
  aiLimiter,
};
