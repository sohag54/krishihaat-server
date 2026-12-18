import { Router } from "express";
import { verifyAuthenticated, verifyToken } from "../../middlewares/auth.middleware.js";
import * as userController from "./user.controller.js";

const router = Router();

router.get("/me", verifyToken, verifyAuthenticated, userController.getMe);
router.patch("/profile", verifyToken, verifyAuthenticated, userController.updateProfile);

export default router;
