import { Router } from "express";
import {
  verifyToken,
  verifyUser,
  verifyVerifiedOperator,
} from "../../middlewares/auth.middleware.js";
import { createRateLimiter } from "../../middlewares/rateLimit.middleware.js";
import * as aiController from "./ai.controller.js";

const router = Router();

const aiRateLimiter = createRateLimiter({
  windowMs: 10 * 60 * 1000,
  maxRequests: 20,
});

router.post("/assistant", verifyToken, verifyUser, aiRateLimiter, aiController.assistant);
router.post(
  "/batch-description",
  verifyToken,
  verifyVerifiedOperator,
  aiRateLimiter,
  aiController.batchDescription
);

export default router;
