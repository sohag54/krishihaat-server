import { Router } from "express";
import { verifyToken, verifyUser } from "../../middlewares/auth.middleware.js";
import * as orderController from "./order.controller.js";

const router = Router();

router.post("/", verifyToken, verifyUser, orderController.createOrder);
router.get("/my", verifyToken, verifyUser, orderController.getMyOrders);
router.get("/by-tran/:tranId", verifyToken, verifyUser, orderController.getOrderByTran);
router.patch("/:id/review", verifyToken, verifyUser, orderController.submitReview);

export default router;
