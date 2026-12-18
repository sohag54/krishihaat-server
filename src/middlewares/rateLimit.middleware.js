/**
 * In-memory sliding-window rate limiter middleware for AI and sensitive endpoints.
 * Keys by authenticated user ID (`req.dbUser._id` / `req.user.sub`) or IP.
 */
export function createRateLimiter({
  windowMs = 10 * 60 * 1000,
  maxRequests = 20,
  keyGenerator = (req) =>
    String(req.dbUser?._id || req.user?.sub || req.ip || "anonymous"),
  now = () => Date.now(),
} = {}) {
  const buckets = new Map();

  return function rateLimitMiddleware(req, res, next) {
    const key = keyGenerator(req);
    const currentTime = now();
    const cutoff = currentTime - windowMs;

    const existing = buckets.get(key) || [];
    const recent = existing.filter((ts) => ts > cutoff);

    if (recent.length >= maxRequests) {
      const oldestInWindow = recent[0];
      const retryAfterSec = Math.max(1, Math.ceil((oldestInWindow + windowMs - currentTime) / 1000));
      res.setHeader("Retry-After", String(retryAfterSec));
      return res.status(429).json({
        success: false,
        message: "Too many AI requests. Please wait a moment and try again.",
        code: "RATE_LIMIT_EXCEEDED",
      });
    }

    recent.push(currentTime);
    buckets.set(key, recent);
    return next();
  };
}
