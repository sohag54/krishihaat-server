import { Router } from "express";
import { verifyOperator, verifyToken, verifyUser } from "../../middlewares/auth.middleware.js";
import * as aiController from "./ai.controller.js";

const router = Router();

router.post("/assistant", verifyToken, verifyUser, aiController.assistant);
router.post("/batch-description", verifyToken, verifyOperator, aiController.batchDescription);

export default router;
