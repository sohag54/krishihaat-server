import { Router } from "express";
import { verifyToken, verifyUser } from "../../middlewares/auth.middleware.js";
import * as paymentController from "./payment.controller.js";

const router = Router();

router.get("/my", verifyToken, verifyUser, paymentController.getMyPayments);
router.post("/success", paymentController.paymentSuccess);
router.post("/fail", paymentController.paymentFail);
router.post("/cancel", paymentController.paymentCancel);

export default router;
