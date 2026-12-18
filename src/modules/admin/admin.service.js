import mongoose from "mongoose";
import User from "../user/user.model.js";
import Batch from "../batch/batch.model.js";
import Payment from "../payment/payment.model.js";

function createHttpError(statusCode, message, code) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  return err;
}

/**
 * MongoDB aggregation pipeline for Admin overview analytics + Recharts chartData.
 */
export async function getAdminStats({
  aggregateUsers = (p) => User.aggregate(p),
  aggregateBatches = (p) => Batch.aggregate(p),
  aggregatePayments = (p) => Payment.aggregate(p),
} = {}) {
  const [userGroups, batchCountRows, revenueRows, chartRows] = await Promise.all([
    aggregateUsers([
      {
        $group: {
          _id: null,
          totalUsers: { $sum: 1 },
          totalOperators: {
            $sum: { $cond: [{ $eq: ["$role", "operator"] }, 1, 0] },
          },
          pendingOperators: {
            $sum: {
              $cond: [
                { $and: [{ $eq: ["$role", "operator"] }, { $eq: ["$isVerified", false] }] },
                1,
                0,
              ],
            },
          },
        },
      },
    ]),
    aggregateBatches([{ $group: { _id: null, totalBatches: { $sum: 1 } } }]),
    aggregatePayments([
      { $match: { status: "VALID" } },
      { $group: { _id: null, totalRevenue: { $sum: "$amount" } } },
    ]),
    aggregatePayments([
      { $match: { status: "VALID" } },
      {
        $group: {
          _id: "$cropName",
          revenue: { $sum: "$amount" },
          transactions: { $sum: 1 },
        },
      },
      { $sort: { revenue: -1 } },
      { $limit: 8 },
    ]),
  ]);

  return {
    totalUsers: userGroups[0]?.totalUsers || 0,
    totalOperators: userGroups[0]?.totalOperators || 0,
    pendingOperators: userGroups[0]?.pendingOperators || 0,
    totalBatches: batchCountRows[0]?.totalBatches || 0,
    totalRevenue: revenueRows[0]?.totalRevenue || 0,
    chartData: chartRows.map((r) => ({
      name: r._id || "Other",
      revenue: r.revenue || 0,
      transactions: r.transactions || 0,
    })),
  };
}

export async function listAllUsers({ role } = {}) {
  const filter = {};
  if (role && ["user", "operator", "admin"].includes(role)) {
    filter.role = role;
  }
  return User.find(filter).sort({ createdAt: -1 }).lean();
}

export async function setOperatorVerification(
  userId,
  isVerified,
  {
    findById = (id) => User.findById(id).lean(),
    updateById = (id, val) =>
      User.findByIdAndUpdate(id, { $set: { isVerified: val } }, { new: true }).lean(),
  } = {}
) {
  if (!mongoose.Types.ObjectId.isValid(userId)) {
    throw createHttpError(400, "Invalid user ID.", "INVALID_ID");
  }
  if (typeof isVerified !== "boolean") {
    throw createHttpError(400, "isVerified must be a boolean.", "VALIDATION_ERROR");
  }

  const target = await findById(userId);
  if (!target) {
    throw createHttpError(404, "User not found.", "NOT_FOUND");
  }
  if (target.role !== "operator") {
    throw createHttpError(
      400,
      "Only operator accounts can be verified or unverified.",
      "INVALID_TARGET_ROLE"
    );
  }

  return updateById(userId, isVerified);
}

export async function listAllBatches({ status } = {}) {
  const filter = {};
  if (status && ["open", "dispatched", "delivered", "cancelled"].includes(status)) {
    filter.status = status;
  }
  const batches = await Batch.find(filter).sort({ createdAt: -1 }).lean();
  return batches.map((b) => ({
    ...b,
    soldKg: Math.max(0, b.totalKg - b.availableKg),
  }));
}

export async function listAllPayments({ status } = {}) {
  const filter = {};
  if (status && ["VALID", "FAILED", "CANCELLED"].includes(status)) {
    filter.status = status;
  }

  const [payments, revenueRows] = await Promise.all([
    Payment.find(filter).sort({ createdAt: -1 }).lean(),
    Payment.aggregate([
      { $match: { status: "VALID" } },
      { $group: { _id: null, totalValidRevenue: { $sum: "$amount" } } },
    ]),
  ]);

  return {
    payments,
    totalValidRevenue: revenueRows[0]?.totalValidRevenue || 0,
  };
}
