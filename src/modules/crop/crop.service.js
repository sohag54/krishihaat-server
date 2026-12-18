import mongoose from "mongoose";
import Crop from "./crop.model.js";
import Batch from "../batch/batch.model.js";

function createHttpError(statusCode, message, code) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  return err;
}

export async function listCrops({ activeOnly = false } = {}) {
  const filter = activeOnly ? { isActive: true } : {};
  return Crop.find(filter).sort({ name: 1 }).lean();
}

export async function createCrop(payload) {
  const { name, category, image, season, description, isActive = true } = payload;
  if (!name?.trim() || !category || !image?.trim() || !season?.trim() || !description?.trim()) {
    throw createHttpError(400, "All crop fields are required.", "VALIDATION_ERROR");
  }
  const existing = await Crop.findOne({ name: name.trim() }).lean();
  if (existing) {
    throw createHttpError(400, "A crop with this name already exists.", "DUPLICATE_CROP");
  }
  return Crop.create({
    name: name.trim(),
    category,
    image: image.trim(),
    season: season.trim(),
    description: description.trim(),
    isActive: Boolean(isActive),
  });
}

export async function updateCrop(id, payload) {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw createHttpError(400, "Invalid crop ID.", "INVALID_ID");
  }

  const allowed = {};
  for (const field of ["name", "category", "image", "season", "description", "isActive"]) {
    if (payload[field] !== undefined) {
      allowed[field] =
        typeof payload[field] === "string" ? payload[field].trim() : payload[field];
    }
  }

  const updated = await Crop.findByIdAndUpdate(id, { $set: allowed }, { new: true, runValidators: true }).lean();
  if (!updated) {
    throw createHttpError(404, "Crop not found.", "NOT_FOUND");
  }
  return updated;
}

export async function deleteCrop(id, { batchExists = (cropId) => Batch.exists({ cropId }) } = {}) {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw createHttpError(400, "Invalid crop ID.", "INVALID_ID");
  }

  const inUse = await batchExists(id);
  if (inUse) {
    throw createHttpError(
      400,
      "Cannot delete a crop used by existing batches. Deactivate it instead.",
      "CROP_IN_USE"
    );
  }

  const deleted = await Crop.findByIdAndDelete(id).lean();
  if (!deleted) {
    throw createHttpError(404, "Crop not found.", "NOT_FOUND");
  }
  return deleted;
}
