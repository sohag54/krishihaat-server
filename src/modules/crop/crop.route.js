import { Router } from "express";
import { verifyAdmin, verifyToken } from "../../middlewares/auth.middleware.js";
import * as cropController from "./crop.controller.js";

const router = Router();

router.get("/", cropController.getCrops);
router.post("/", verifyToken, verifyAdmin, cropController.createCrop);
router.patch("/:id", verifyToken, verifyAdmin, cropController.updateCrop);
router.delete("/:id", verifyToken, verifyAdmin, cropController.deleteCrop);

export default router;
