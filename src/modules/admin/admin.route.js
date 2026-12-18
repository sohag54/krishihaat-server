import { Router } from "express";
import { verifyAdmin, verifyToken } from "../../middlewares/auth.middleware.js";
import * as adminController from "./admin.controller.js";

const router = Router();

router.use(verifyToken, verifyAdmin);

router.get("/stats", adminController.getStats);
router.get("/users", adminController.getUsers);
router.patch("/users/:id/verify", adminController.verifyOperatorAccount);
router.get("/batches", adminController.getBatches);
router.get("/payments", adminController.getPayments);

export default router;
