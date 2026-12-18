import { Router } from "express";
import * as paymentController from "./payment.controller.js";

const router = Router();

router.post("/success", paymentController.paymentSuccess);
router.post("/fail", paymentController.paymentFail);
router.post("/cancel", paymentController.paymentCancel);

export default router;
