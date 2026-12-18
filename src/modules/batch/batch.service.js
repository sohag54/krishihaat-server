import mongoose from "mongoose";
import Batch from "./batch.model.js";
import Crop from "../crop/crop.model.js";
import Order from "../order/order.model.js";
import Payment from "../payment/payment.model.js";

function createHttpError(statusCode, message, code) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  return err;
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Builds the MongoDB filter object for public GET /api/batches (Challenge 1).
 */
export function buildBatchQuery({
  search,
  category,
  district,
  inStockOnly,
  status = "open",
} = {}) {
  const query = {};
  if (status) {
    query.status = status;
  }
  if (inStockOnly === true || inStockOnly === "true") {
    query.availableKg = { $gt: 0 };
  }
  if (category && String(category).trim()) {
    query.category = String(category).trim();
  }
  if (district && String(district).trim()) {
    query.district = String(district).trim();
  }
  if (search && String(search).trim()) {
    const safeRegex = new RegExp(escapeRegex(String(search).trim()), "i");
    query.$or = [{ title: safeRegex }, { cropName: safeRegex }];
  }
  return query;
}

/**
 * Maps sort query param to MongoDB sort specification (Challenge 1).
 */
export function getBatchSort(sort) {
  switch (sort) {
    case "price-asc":
      return { pricePerKg: 1, createdAt: -1 };
    case "price-desc":
      return { pricePerKg: -1, createdAt: -1 };
    case "harvest-asc":
      return { harvestDate: 1, createdAt: -1 };
    default:
      return { createdAt: -1 };
  }
}

/**
 * Aggregates average farm ratings and review counts from eligible DELIVERED orders only.
 */
export async function getFarmRatingsByOperator(
  operatorEmails,
  aggregateOrders = (pipeline) => Order.aggregate(pipeline)
) {
  if (!operatorEmails.length) return new Map();

  const rows = await aggregateOrders([
    {
      $match: {
        operatorEmail: { $in: operatorEmails },
        status: "delivered",
        "review.rating": { $gte: 1, $lte: 5 },
      },
    },
    {
      $group: {
        _id: "$operatorEmail",
        avgRating: { $avg: "$review.rating" },
        reviewCount: { $sum: 1 },
      },
    },
  ]);

  const map = new Map();
  for (const row of rows) {
    map.set(row._id, {
      farmRating: Number(row.avgRating.toFixed(1)),
      reviewCount: row.reviewCount,
    });
  }
  return map;
}

/**
 * Lists paginated, filtered, sorted open batches (Challenges 1 & 3).
 */
export async function listBatches(
  params = {},
  {
    findBatches = (query, sortBy, skip, limit) =>
      Batch.find(query).sort(sortBy).skip(skip).limit(limit).lean(),
    countBatches = (query) => Batch.countDocuments(query),
    getRatings = (emails) => getFarmRatingsByOperator(emails),
  } = {}
) {
  const page = Math.max(1, Number(params.page) || 1);
  const limit = Math.min(50, Math.max(1, Number(params.limit) || 9));
  const query = buildBatchQuery(params);
  const sortBy = getBatchSort(params.sort);
  const skip = (page - 1) * limit;

  const [rawBatches, total] = await Promise.all([
    findBatches(query, sortBy, skip, limit),
    countBatches(query),
  ]);

  const operatorEmails = [...new Set(rawBatches.map((b) => b.operatorEmail).filter(Boolean))];
  const ratingsMap = await getRatings(operatorEmails);

  const batches = rawBatches.map((batch) => {
    const ratingInfo = ratingsMap.get(batch.operatorEmail) || {
      farmRating: null,
      reviewCount: 0,
    };
    return {
      ...batch,
      farmRating: ratingInfo.farmRating,
      reviewCount: ratingInfo.reviewCount,
    };
  });

  return {
    batches,
    total,
    page,
    totalPages: Math.max(1, Math.ceil(total / limit)),
  };
}

/**
 * Fetches a single batch by ID along with eligible delivered farm rating summary & recent reviews.
 */
export async function getBatchById(
  id,
  {
    findBatch = (batchId) => Batch.findById(batchId).lean(),
    getRatings = (emails) => getFarmRatingsByOperator(emails),
    findEligibleReviews = (batchObjectId) =>
      Order.find({
        batchId: batchObjectId,
        status: "delivered",
        "review.rating": { $gte: 1, $lte: 5 },
      })
        .select("buyerName review createdAt")
        .sort({ "review.createdAt": -1 })
        .limit(5)
        .lean(),
  } = {}
) {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw createHttpError(400, "Invalid batch ID.", "INVALID_ID");
  }

  const batch = await findBatch(id);
  if (!batch) {
    throw createHttpError(404, "Harvest batch not found.", "NOT_FOUND");
  }

  const [ratingsMap, recentReviews] = await Promise.all([
    getRatings([batch.operatorEmail]),
    findEligibleReviews(batch._id),
  ]);

  const ratingInfo = ratingsMap.get(batch.operatorEmail) || {
    farmRating: null,
    reviewCount: 0,
  };

  return {
    batch,
    farmRating: ratingInfo.farmRating,
    reviewCount: ratingInfo.reviewCount,
    reviews: recentReviews.map((r) => ({
      buyerName: r.buyerName,
      rating: r.review.rating,
      comment: r.review.comment,
      createdAt: r.review.createdAt,
    })),
  };
}

// --- Phase 4: Operator Batch Management & Stats ---

const ALLOWED_BATCH_TRANSITIONS = {
  open: ["dispatched", "cancelled"],
  dispatched: ["delivered"],
  delivered: [],
  cancelled: [],
};

function assertHttpUrl(value, fieldName) {
  if (typeof value !== "string" || !value.trim()) {
    throw createHttpError(400, `${fieldName} is required.`, "VALIDATION_ERROR");
  }
  const trimmed = value.trim();
  if (!/^https?:\/\/.+/i.test(trimmed)) {
    throw createHttpError(
      400,
      `${fieldName} must be a valid http:// or https:// URL.`,
      "VALIDATION_ERROR"
    );
  }
  return trimmed;
}

export function validateBatchNumericFields({ totalKg, pricePerKg, minOrderKg, deliveryCharge }) {
  if (typeof totalKg !== "number" || !Number.isFinite(totalKg) || totalKg <= 0) {
    throw createHttpError(400, "totalKg must be a positive number.", "VALIDATION_ERROR");
  }
  if (typeof pricePerKg !== "number" || !Number.isFinite(pricePerKg) || pricePerKg <= 0) {
    throw createHttpError(400, "pricePerKg must be a positive number.", "VALIDATION_ERROR");
  }
  if (typeof minOrderKg !== "number" || !Number.isInteger(minOrderKg) || minOrderKg < 1) {
    throw createHttpError(400, "minOrderKg must be a positive whole number.", "VALIDATION_ERROR");
  }
  if (typeof deliveryCharge !== "number" || !Number.isFinite(deliveryCharge) || deliveryCharge < 0) {
    throw createHttpError(400, "deliveryCharge must be a non-negative number.", "VALIDATION_ERROR");
  }
}

export async function listOperatorBatches(operatorEmail) {
  const batches = await Batch.find({
    operatorEmail: String(operatorEmail).toLowerCase().trim(),
  })
    .sort({ createdAt: -1 })
    .lean();

  return batches.map((b) => ({
    ...b,
    soldKg: Math.max(0, b.totalKg - b.availableKg),
  }));
}

export async function createBatch(
  payload,
  operatorUser,
  {
    findCropById = (id) => Crop.findById(id).lean(),
    createBatchRecord = (doc) => Batch.create(doc),
    now = () => Date.now(),
  } = {}
) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw createHttpError(400, "Invalid batch payload.", "VALIDATION_ERROR");
  }

  const { cropId, title, description, district, harvestDate } = payload;
  if (!cropId || !mongoose.Types.ObjectId.isValid(String(cropId))) {
    throw createHttpError(400, "Valid cropId is required.", "INVALID_ID");
  }
  if (!title?.trim() || !description?.trim() || !district?.trim()) {
    throw createHttpError(400, "Title, description, image, and district are required.", "VALIDATION_ERROR");
  }
  const image = assertHttpUrl(payload.image, "image");

  const parsedHarvestDate = new Date(harvestDate);
  if (Number.isNaN(parsedHarvestDate.getTime()) || parsedHarvestDate.getTime() <= now()) {
    throw createHttpError(400, "harvestDate must be a valid future date.", "VALIDATION_ERROR");
  }

  const totalKg = Number(payload.totalKg);
  const pricePerKg = Number(payload.pricePerKg);
  const minOrderKg = Number(payload.minOrderKg);
  const deliveryCharge = Number(payload.deliveryCharge);
  validateBatchNumericFields({ totalKg, pricePerKg, minOrderKg, deliveryCharge });

  if (minOrderKg > totalKg) {
    throw createHttpError(400, "minOrderKg cannot exceed totalKg.", "VALIDATION_ERROR");
  }

  const crop = await findCropById(String(cropId));
  if (!crop) {
    throw createHttpError(404, "Selected crop not found.", "NOT_FOUND");
  }
  if (!crop.isActive) {
    throw createHttpError(400, "Cannot create batch from an inactive crop.", "INACTIVE_CROP");
  }

  return createBatchRecord({
    cropId: crop._id,
    cropName: crop.name,
    category: crop.category,
    title: title.trim(),
    description: description.trim(),
    image: image.trim(),
    district: district.trim(),
    harvestDate: parsedHarvestDate,
    totalKg,
    availableKg: totalKg,
    pricePerKg,
    minOrderKg,
    deliveryCharge,
    status: "open",
    operatorName: operatorUser.name,
    operatorEmail: String(operatorUser.email).toLowerCase().trim(),
    farmName: operatorUser.farmName || operatorUser.name,
  });
}

export async function updateOperatorBatch(
  id,
  payload,
  operatorEmail,
  {
    findBatch = (batchId) => Batch.findById(batchId).lean(),
    atomicUpdateBatch = (filter, updateOp) =>
      Batch.findOneAndUpdate(filter, updateOp, { new: true, runValidators: true }).lean(),
    now = () => Date.now(),
  } = {}
) {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw createHttpError(400, "Invalid batch ID.", "INVALID_ID");
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw createHttpError(400, "Invalid batch update payload.", "VALIDATION_ERROR");
  }

  const email = String(operatorEmail).toLowerCase().trim();
  const batch = await findBatch(id);
  if (!batch) {
    throw createHttpError(404, "Harvest batch not found.", "NOT_FOUND");
  }
  if (batch.operatorEmail !== email) {
    throw createHttpError(403, "You can only edit your own batches.", "FORBIDDEN");
  }
  if (batch.status !== "open") {
    throw createHttpError(400, "Only open batches can be edited.", "BATCH_NOT_OPEN");
  }

  const soldKg = Math.max(0, batch.totalKg - batch.availableKg);
  const nextTotalKg = payload.totalKg !== undefined ? Number(payload.totalKg) : batch.totalKg;
  const nextPricePerKg = payload.pricePerKg !== undefined ? Number(payload.pricePerKg) : batch.pricePerKg;
  const nextMinOrderKg = payload.minOrderKg !== undefined ? Number(payload.minOrderKg) : batch.minOrderKg;
  const nextDeliveryCharge =
    payload.deliveryCharge !== undefined ? Number(payload.deliveryCharge) : batch.deliveryCharge;

  validateBatchNumericFields({
    totalKg: nextTotalKg,
    pricePerKg: nextPricePerKg,
    minOrderKg: nextMinOrderKg,
    deliveryCharge: nextDeliveryCharge,
  });

  if (nextMinOrderKg > nextTotalKg) {
    throw createHttpError(400, "minOrderKg cannot exceed totalKg.", "VALIDATION_ERROR");
  }

  if (nextTotalKg < soldKg) {
    throw createHttpError(
      400,
      `totalKg cannot be set lower than kg already sold (${soldKg} kg).`,
      "TOTAL_BELOW_SOLD"
    );
  }

  const setFields = {
    pricePerKg: nextPricePerKg,
    minOrderKg: nextMinOrderKg,
    deliveryCharge: nextDeliveryCharge,
  };

  for (const field of ["title", "description", "district"]) {
    if (payload[field] !== undefined) {
      if (typeof payload[field] !== "string" || !payload[field].trim()) {
        throw createHttpError(400, `${field} cannot be empty.`, "VALIDATION_ERROR");
      }
      setFields[field] = payload[field].trim();
    }
  }
  if (payload.image !== undefined) {
    setFields.image = assertHttpUrl(payload.image, "image");
  }

  if (payload.harvestDate !== undefined) {
    const parsedDate = new Date(payload.harvestDate);
    if (Number.isNaN(parsedDate.getTime()) || parsedDate.getTime() <= now()) {
      throw createHttpError(400, "harvestDate must be a future date.", "VALIDATION_ERROR");
    }
    setFields.harvestDate = parsedDate;
  }

  // Atomic conditional delta update prevents overwriting concurrent payment stock decrements
  const deltaKg = nextTotalKg - batch.totalKg;
  const filter = {
    _id: batch._id,
    operatorEmail: email,
    status: "open",
    ...(deltaKg < 0 ? { availableKg: { $gte: -deltaKg } } : {}),
  };
  const updateOp = {
    $set: setFields,
    ...(deltaKg !== 0 ? { $inc: { totalKg: deltaKg, availableKg: deltaKg } } : {}),
  };

  const updated = await atomicUpdateBatch(filter, updateOp);
  if (!updated) {
    throw createHttpError(
      409,
      "Batch stock or status changed concurrently; please refresh and retry.",
      "CONFLICT"
    );
  }
  return updated;
}

export async function deleteOperatorBatch(
  id,
  operatorEmail,
  {
    findBatch = (batchId) => Batch.findById(batchId).lean(),
    runInTransaction = async (fn) => {
      const session = await mongoose.startSession();
      try {
        let out;
        await session.withTransaction(async () => {
          out = await fn(session);
        });
        return out;
      } finally {
        await session.endSession();
      }
    },
    txOps = null,
  } = {}
) {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw createHttpError(400, "Invalid batch ID.", "INVALID_ID");
  }

  const email = String(operatorEmail).toLowerCase().trim();
  const batch = await findBatch(id);
  if (!batch) {
    throw createHttpError(404, "Harvest batch not found.", "NOT_FOUND");
  }
  if (batch.operatorEmail !== email) {
    throw createHttpError(403, "You can only delete your own batches.", "FORBIDDEN");
  }
  if (batch.status !== "open") {
    throw createHttpError(400, "Only open batches can be deleted.", "BATCH_NOT_OPEN");
  }

  const ops = txOps || {
    deleteOpenBatch: (batchId, opEmail, session) =>
      Batch.findOneAndDelete(
        { _id: batchId, operatorEmail: opEmail, status: "open" },
        { session }
      ).lean(),
    hasConfirmedOrders: (batchId, session) =>
      Order.exists({
        batchId,
        status: { $in: ["confirmed", "dispatched", "delivered"] },
      }).session(session),
  };

  return runInTransaction(async (session) => {
    // Write-lock / delete the Batch document FIRST inside the transaction so any
    // concurrent handlePaymentSuccess or transitionBatchStatus serializes on the
    // same Batch document via MongoDB WiredTiger WriteConflict.
    const deleted = await ops.deleteOpenBatch(batch._id, email, session);
    if (!deleted) {
      throw createHttpError(
        409,
        "Batch could not be deleted; status or existence changed concurrently.",
        "CONFLICT"
      );
    }

    const locked = await ops.hasConfirmedOrders(batch._id, session);
    if (locked) {
      throw createHttpError(
        400,
        "Cannot delete a batch that has confirmed, dispatched, or delivered orders.",
        "BATCH_HAS_ORDERS"
      );
    }

    return deleted;
  });
}

export async function transitionBatchStatus(
  id,
  nextStatus,
  operatorEmail,
  {
    findBatch = (batchId) => Batch.findById(batchId).lean(),
    runInTransaction = async (fn) => {
      const session = await mongoose.startSession();
      try {
        let out;
        await session.withTransaction(async () => {
          out = await fn(session);
        });
        return out;
      } finally {
        await session.endSession();
      }
    },
    txOps = null,
  } = {}
) {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw createHttpError(400, "Invalid batch ID.", "INVALID_ID");
  }
  if (typeof nextStatus !== "string" || !nextStatus.trim()) {
    throw createHttpError(400, "Target status is required.", "VALIDATION_ERROR");
  }

  const batch = await findBatch(id);
  if (!batch) {
    throw createHttpError(404, "Harvest batch not found.", "NOT_FOUND");
  }
  if (batch.operatorEmail !== String(operatorEmail).toLowerCase().trim()) {
    throw createHttpError(403, "You can only manage your own batches.", "FORBIDDEN");
  }

  const allowedNext = ALLOWED_BATCH_TRANSITIONS[batch.status] || [];
  if (!allowedNext.includes(nextStatus)) {
    throw createHttpError(
      400,
      `Invalid status transition from '${batch.status}' to '${nextStatus}'.`,
      "INVALID_STATUS_TRANSITION"
    );
  }

  const ops = txOps || {
    updateBatch: (batchId, fromStatus, toStatus, session) =>
      Batch.findOneAndUpdate(
        { _id: batchId, status: fromStatus },
        { $set: { status: toStatus } },
        { new: true, session }
      ).lean(),
    cascadeOrders: (filter, update, session) =>
      Order.updateMany(filter, { $set: update }, { session }),
  };

  return runInTransaction(async (session) => {
    const updatedBatch = await ops.updateBatch(batch._id, batch.status, nextStatus, session);
    if (!updatedBatch) {
      throw createHttpError(409, "Batch status changed concurrently.", "CONFLICT");
    }

    if (batch.status === "open" && nextStatus === "dispatched") {
      await ops.cascadeOrders(
        { batchId: batch._id, status: "confirmed" },
        { status: "dispatched" },
        session
      );
    } else if (batch.status === "open" && nextStatus === "cancelled") {
      await ops.cascadeOrders(
        { batchId: batch._id, status: "confirmed" },
        { status: "cancelled", paymentStatus: "refund_pending" },
        session
      );
    } else if (batch.status === "dispatched" && nextStatus === "delivered") {
      await ops.cascadeOrders(
        { batchId: batch._id, status: "dispatched" },
        { status: "delivered" },
        session
      );
    }

    return updatedBatch;
  });
}

export async function getBatchOrdersForOperator(id, operatorEmail) {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw createHttpError(400, "Invalid batch ID.", "INVALID_ID");
  }

  const batch = await Batch.findById(id).lean();
  if (!batch) {
    throw createHttpError(404, "Harvest batch not found.", "NOT_FOUND");
  }
  if (batch.operatorEmail !== String(operatorEmail).toLowerCase().trim()) {
    throw createHttpError(403, "You can only view orders for your own batches.", "FORBIDDEN");
  }

  const [orders, revenueRows] = await Promise.all([
    Order.find({ batchId: batch._id }).sort({ createdAt: -1 }).lean(),
    Payment.aggregate([
      { $match: { batchId: batch._id, status: "VALID" } },
      { $group: { _id: null, revenue: { $sum: "$amount" } } },
    ]),
  ]);

  const totalKgSold = Math.max(0, batch.totalKg - batch.availableKg);
  const revenue = revenueRows[0]?.revenue || 0;

  return {
    batch,
    summary: {
      totalOrders: orders.length,
      totalKgSold,
      kgLeft: batch.availableKg,
      revenue,
    },
    orders,
  };
}

export async function getOperatorStats(
  operatorEmail,
  {
    aggregateBatches = (p) => Batch.aggregate(p),
    aggregateOrders = (p) => Order.aggregate(p),
    aggregatePayments = (p) => Payment.aggregate(p),
  } = {}
) {
  const email = String(operatorEmail).toLowerCase().trim();

  const [batchStats, orderStats, paymentStats] = await Promise.all([
    aggregateBatches([
      { $match: { operatorEmail: email } },
      {
        $group: {
          _id: null,
          totalBatches: { $sum: 1 },
          openBatches: {
            $sum: { $cond: [{ $eq: ["$status", "open"] }, 1, 0] },
          },
        },
      },
    ]),
    aggregateOrders([
      {
        $match: {
          operatorEmail: email,
          status: { $in: ["confirmed", "dispatched", "delivered"] },
        },
      },
      {
        $group: {
          _id: null,
          totalKgSold: { $sum: "$quantityKg" },
        },
      },
    ]),
    aggregatePayments([
      { $match: { operatorEmail: email, status: "VALID" } },
      { $group: { _id: null, totalRevenue: { $sum: "$amount" } } },
    ]),
  ]);

  return {
    totalBatches: batchStats[0]?.totalBatches || 0,
    openBatches: batchStats[0]?.openBatches || 0,
    totalKgSold: orderStats[0]?.totalKgSold || 0,
    totalRevenue: paymentStats[0]?.totalRevenue || 0,
  };
}
