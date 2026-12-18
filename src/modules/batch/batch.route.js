import { Router } from "express";
import {
  verifyOperator,
  verifyToken,
  verifyVerifiedOperator,
} from "../../middlewares/auth.middleware.js";
import * as batchController from "./batch.controller.js";

const router = Router();

// Specific static paths MUST precede /:id
router.get("/operator/my", verifyToken, verifyOperator, batchController.getOperatorBatches);

router.get("/", batchController.getBatches);
router.post("/", verifyToken, verifyVerifiedOperator, batchController.createBatch);
router.get("/:id/orders", verifyToken, verifyOperator, batchController.getBatchOrders);
router.patch("/:id/status", verifyToken, verifyOperator, batchController.updateBatchStatus);
router.patch("/:id", verifyToken, verifyVerifiedOperator, batchController.updateBatch);
router.delete("/:id", verifyToken, verifyOperator, batchController.deleteBatch);
router.get("/:id", batchController.getBatchById);

export default router;
