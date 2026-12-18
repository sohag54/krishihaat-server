import { Router } from "express";
import { verifyOperator, verifyToken } from "../../middlewares/auth.middleware.js";
import * as batchController from "../batch/batch.controller.js";

const router = Router();

router.get("/stats", verifyToken, verifyOperator, batchController.getOperatorStats);

export default router;
