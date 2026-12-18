import mongoose from "mongoose";
import Crop, { CROP_CATEGORIES } from "./crop.model.js";
import Batch from "../batch/batch.model.js";

function createHttpError(statusCode, message, code) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  return err;
}

export function parseStrictBoolean(value, fieldName = "isActive") {
  if (typeof value === "boolean") return value;
  if (value === "true") return true;
  if (value === "false") return false;
  throw createHttpError(
    400,
    `${fieldName} must be a boolean (true or false).`,
    "VALIDATION_ERROR"
  );
}

function assertNonEmptyString(value, fieldName) {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw createHttpError(400, `${fieldName} must be a non-empty string.`, "VALIDATION_ERROR");
  }
  return value.trim();
}

function assertValidCategory(category) {
  if (typeof category !== "string" || !CROP_CATEGORIES.includes(category)) {
    throw createHttpError(
      400,
      `category must be one of: ${CROP_CATEGORIES.join(", ")}.`,
      "VALIDATION_ERROR"
    );
  }
  return category;
}

export async function listCrops({ activeOnly = false } = {}) {
  const filter = activeOnly ? { isActive: true } : {};
  return Crop.find(filter).sort({ name: 1 }).lean();
}

export async function createCrop(
  payload,
  {
    findByName = (name) => Crop.findOne({ name }).lean(),
    createRecord = (doc) => Crop.create(doc),
  } = {}
) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw createHttpError(400, "Invalid crop payload.", "VALIDATION_ERROR");
  }

  const name = assertNonEmptyString(payload.name, "name");
  const category = assertValidCategory(payload.category);
  const image = assertNonEmptyString(payload.image, "image");
  const season = assertNonEmptyString(payload.season, "season");
  const description = assertNonEmptyString(payload.description, "description");
  const isActive =
    payload.isActive === undefined ? true : parseStrictBoolean(payload.isActive, "isActive");

  const existing = await findByName(name);
  if (existing) {
    throw createHttpError(400, "A crop with this name already exists.", "DUPLICATE_CROP");
  }

  try {
    return await createRecord({
      name,
      category,
      image,
      season,
      description,
      isActive,
    });
  } catch (error) {
    if (error?.code === 11000) {
      throw createHttpError(400, "A crop with this name already exists.", "DUPLICATE_CROP");
    }
    throw error;
  }
}

export async function updateCrop(
  id,
  payload,
  {
    updateById = (cropId, update) =>
      Crop.findByIdAndUpdate(cropId, { $set: update }, { new: true, runValidators: true }).lean(),
  } = {}
) {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw createHttpError(400, "Invalid crop ID.", "INVALID_ID");
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw createHttpError(400, "Invalid crop update payload.", "VALIDATION_ERROR");
  }

  const allowed = {};
  if (payload.name !== undefined) allowed.name = assertNonEmptyString(payload.name, "name");
  if (payload.category !== undefined) allowed.category = assertValidCategory(payload.category);
  if (payload.image !== undefined) allowed.image = assertNonEmptyString(payload.image, "image");
  if (payload.season !== undefined) allowed.season = assertNonEmptyString(payload.season, "season");
  if (payload.description !== undefined) {
    allowed.description = assertNonEmptyString(payload.description, "description");
  }
  if (payload.isActive !== undefined) {
    allowed.isActive = parseStrictBoolean(payload.isActive, "isActive");
  }

  if (Object.keys(allowed).length === 0) {
    throw createHttpError(400, "No valid crop fields provided for update.", "EMPTY_UPDATE");
  }

  try {
    const updated = await updateById(id, allowed);
    if (!updated) {
      throw createHttpError(404, "Crop not found.", "NOT_FOUND");
    }
    return updated;
  } catch (error) {
    if (error?.code === 11000) {
      throw createHttpError(400, "A crop with this name already exists.", "DUPLICATE_CROP");
    }
    throw error;
  }
}

export async function deleteCrop(
  id,
  {
    batchExists = (cropId) => Batch.exists({ cropId }),
    deleteById = (cropId) => Crop.findByIdAndDelete(cropId).lean(),
  } = {}
) {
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

  const deleted = await deleteById(id);
  if (!deleted) {
    throw createHttpError(404, "Crop not found.", "NOT_FOUND");
  }
  return deleted;
}
