import { ipKeyGenerator, rateLimit } from "express-rate-limit";

export const gameWriteRateLimit = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: 100,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: (req) => ipKeyGenerator(req.ip ?? "unknown"),
  handler: (_req, res) => {
    res.status(429).json({ error: "Too many requests. Please try again in a few minutes." });
  },
});
