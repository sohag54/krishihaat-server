import { Router } from "express";
import * as batchController from "./batch.controller.js";

const router = Router();

router.get("/", batchController.getBatches);
router.get("/:id", batchController.getBatchById);

export default router;
