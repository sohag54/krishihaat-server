import mongoose from "mongoose";
import Batch from "./batch.model.js";
import Order from "../order/order.model.js";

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
 * Aggregates average farm ratings and review counts from delivered orders.
 */
async function getFarmRatingsByOperator(operatorEmails) {
  if (!operatorEmails.length) return new Map();

  const rows = await Order.aggregate([
    {
      $match: {
        operatorEmail: { $in: operatorEmails },
        "review.rating": { $gte: 1 },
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
export async function listBatches(params = {}) {
  const page = Math.max(1, Number(params.page) || 1);
  const limit = Math.min(50, Math.max(1, Number(params.limit) || 9));
  const query = buildBatchQuery(params);
  const sortBy = getBatchSort(params.sort);

  const [rawBatches, total] = await Promise.all([
    Batch.find(query)
      .sort(sortBy)
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    Batch.countDocuments(query),
  ]);

  const operatorEmails = [...new Set(rawBatches.map((b) => b.operatorEmail).filter(Boolean))];
  const ratingsMap = await getFarmRatingsByOperator(operatorEmails);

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
 * Fetches a single batch by ID along with farm rating summary & recent reviews.
 */
export async function getBatchById(id) {
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw createHttpError(400, "Invalid batch ID.", "INVALID_ID");
  }

  const batch = await Batch.findById(id).lean();
  if (!batch) {
    throw createHttpError(404, "Harvest batch not found.", "NOT_FOUND");
  }

  const [ratingsMap, recentReviews] = await Promise.all([
    getFarmRatingsByOperator([batch.operatorEmail]),
    Order.find({
      batchId: batch._id,
      "review.rating": { $gte: 1 },
    })
      .select("buyerName review createdAt")
      .sort({ "review.createdAt": -1 })
      .limit(5)
      .lean(),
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
