import User from "./user.model.js";

function createHttpError(statusCode, message, code) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  return err;
}

export async function getMyProfile(dbUser) {
  return dbUser;
}

export async function updateMyProfile(
  dbUser,
  payload,
  {
    updateById = (id, update) =>
      User.findByIdAndUpdate(id, { $set: update }, { new: true, runValidators: true }).lean(),
  } = {}
) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw createHttpError(400, "Invalid profile payload.", "VALIDATION_ERROR");
  }

  const allowed = {};
  if (payload.name !== undefined) {
    if (typeof payload.name !== "string" || !payload.name.trim()) {
      throw createHttpError(400, "Name cannot be empty.", "VALIDATION_ERROR");
    }
    allowed.name = payload.name.trim();
  }
  for (const field of ["image", "phone", "district", "address"]) {
    if (payload[field] !== undefined) {
      if (typeof payload[field] !== "string") {
        throw createHttpError(400, `${field} must be a string.`, "VALIDATION_ERROR");
      }
      const trimmed = payload[field].trim();
      if (field === "image" && trimmed && !/^https?:\/\/.+/i.test(trimmed)) {
        throw createHttpError(
          400,
          "image must be a valid http:// or https:// URL.",
          "VALIDATION_ERROR"
        );
      }
      allowed[field] = trimmed;
    }
  }
  if (dbUser.role === "operator" && payload.farmName !== undefined) {
    if (typeof payload.farmName !== "string" || !payload.farmName.trim()) {
      throw createHttpError(
        400,
        "Farm Name cannot be empty for operators.",
        "VALIDATION_ERROR"
      );
    }
    allowed.farmName = payload.farmName.trim();
  }

  if (Object.keys(allowed).length === 0) {
    throw createHttpError(400, "No valid profile fields provided.", "EMPTY_UPDATE");
  }

  const updated = await updateById(dbUser._id, allowed);
  if (!updated) {
    throw createHttpError(404, "User account not found.", "NOT_FOUND");
  }
  return updated;
}
