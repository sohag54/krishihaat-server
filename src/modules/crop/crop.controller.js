import * as cropService from "./crop.service.js";

export async function getCrops(req, res, next) {
  try {
    const activeOnly = req.query.activeOnly === "true";
    const crops = await cropService.listCrops({ activeOnly });
    res.status(200).json({ success: true, crops });
  } catch (error) {
    next(error);
  }
}

export async function createCrop(req, res, next) {
  try {
    const crop = await cropService.createCrop(req.body);
    res.status(201).json({ success: true, crop });
  } catch (error) {
    next(error);
  }
}

export async function updateCrop(req, res, next) {
  try {
    const crop = await cropService.updateCrop(req.params.id, req.body);
    res.status(200).json({ success: true, crop });
  } catch (error) {
    next(error);
  }
}

export async function deleteCrop(req, res, next) {
  try {
    const crop = await cropService.deleteCrop(req.params.id);
    res.status(200).json({ success: true, message: "Crop deleted successfully.", crop });
  } catch (error) {
    next(error);
  }
}
