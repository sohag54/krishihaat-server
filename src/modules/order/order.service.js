import crypto from "node:crypto";
import mongoose from "mongoose";
import Batch from "../batch/batch.model.js";
import Order from "./order.model.js";
import Payment from "../payment/payment.model.js";
import { initSslCommerzPayment } from "../payment/payment.service.js";

function createHttpError(statusCode, message, code) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  return err;
}

function assertNonEmptyString(value, fieldName) {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw createHttpError(400, `${fieldName} is required.`, "VALIDATION_ERROR");
  }
  return value.trim();
}

export function generateTranId() {
  return `KH-${Date.now()}-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
}

export function calculateOrderTotal(quantityKg, pricePerKg, deliveryCharge) {
  return quantityKg * pricePerKg + deliveryCharge;
}

/**
 * Validates pre-order rules, calculates totalAmount on the server, creates a
 * pending/unpaid order with operatorEmail copied from the batch, and starts SSLCommerz.
 */
export async function createPreOrder(
  payload,
  buyerUser,
  {
    findBatchById = (id) => Batch.findById(id).lean(),
    createOrderRecord = (doc) => Order.create(doc),
    markOrderInitFailed = (orderId) =>
      Order.findByIdAndUpdate(orderId, { $set: { status: "failed" } }),
    initPayment = (order) => initSslCommerzPayment(order),
    now = () => Date.now(),
  } = {}
) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw createHttpError(400, "Invalid order payload.", "VALIDATION_ERROR");
  }

  const { batchId, quantityKg } = payload;
  if (!batchId || !mongoose.Types.ObjectId.isValid(String(batchId))) {
    throw createHttpError(400, "Invalid batch ID.", "INVALID_ID");
  }

  const buyerPhone = assertNonEmptyString(payload.buyerPhone, "buyerPhone");
  const deliveryDistrict = assertNonEmptyString(
    payload.deliveryDistrict,
    "deliveryDistrict"
  );
  const deliveryAddress = assertNonEmptyString(
    payload.deliveryAddress,
    "deliveryAddress"
  );

  if (typeof quantityKg !== "number" || !Number.isInteger(quantityKg)) {
    throw createHttpError(
      400,
      "quantityKg must be a whole number.",
      "INVALID_QUANTITY"
    );
  }

  const batch = await findBatchById(String(batchId));
  if (!batch) {
    throw createHttpError(404, "Harvest batch not found.", "NOT_FOUND");
  }

  if (batch.status !== "open") {
    throw createHttpError(
      400,
      "This batch is not open for pre-orders.",
      "BATCH_NOT_OPEN"
    );
  }

  if (new Date(batch.harvestDate).getTime() <= now()) {
    throw createHttpError(
      400,
      "Harvest date has passed; orders are closed.",
      "HARVEST_PASSED"
    );
  }

  if (batch.availableKg <= 0) {
    throw createHttpError(400, "This batch is Sold Out.", "SOLD_OUT");
  }

  if (quantityKg < batch.minOrderKg) {
    throw createHttpError(
      400,
      `Minimum order for this batch is ${batch.minOrderKg} kg.`,
      "MIN_ORDER_NOT_MET"
    );
  }

  if (quantityKg > batch.availableKg) {
    throw createHttpError(
      400,
      `Only ${batch.availableKg} kg available in this batch.`,
      "INSUFFICIENT_STOCK"
    );
  }

  const totalAmount = calculateOrderTotal(
    quantityKg,
    batch.pricePerKg,
    batch.deliveryCharge
  );
  const tranId = generateTranId();

  const orderDoc = await createOrderRecord({
    batchId: batch._id,
    batchTitle: batch.title,
    cropName: batch.cropName,
    image: batch.image,
    harvestDate: batch.harvestDate,
    operatorEmail: String(batch.operatorEmail).toLowerCase().trim(),
    farmName: batch.farmName,
    buyerName: buyerUser.name,
    buyerEmail: String(buyerUser.email).toLowerCase().trim(),
    buyerPhone,
    deliveryAddress,
    deliveryDistrict,
    quantityKg,
    pricePerKg: batch.pricePerKg,
    deliveryCharge: batch.deliveryCharge,
    totalAmount,
    status: "pending",
    paymentStatus: "unpaid",
    tranId,
  });

  let gatewayUrl;
  try {
    gatewayUrl = await initPayment(orderDoc);
  } catch (initError) {
    // Preserve auditability without leaving an unexplained pending order
    await markOrderInitFailed(orderDoc._id);
    throw initError;
  }

  return {
    orderId: String(orderDoc._id),
    tranId: orderDoc.tranId,
    totalAmount: orderDoc.totalAmount,
    gatewayUrl,
  };
}

/**
 * Returns orders strictly belonging to the authenticated buyer.
 */
export async function getMyOrders(buyerEmail, { status } = {}) {
  const filter = { buyerEmail: String(buyerEmail).toLowerCase().trim() };
  if (status && status !== "all") {
    filter.status = String(status).trim();
  }
  return Order.find(filter).sort({ createdAt: -1 }).lean();
}

/**
 * Returns a single order by tranId ONLY if it belongs to the authenticated buyer.
 */
export async function getOrderByTranId(tranId, buyerEmail) {
  const cleanTranId = String(tranId || "").trim();
  if (!cleanTranId) {
    throw createHttpError(400, "Transaction ID is required.", "VALIDATION_ERROR");
  }

  const order = await Order.findOne({
    tranId: cleanTranId,
    buyerEmail: String(buyerEmail).toLowerCase().trim(),
  }).lean();

  if (!order) {
    throw createHttpError(404, "Order not found.", "NOT_FOUND");
  }

  const payment = await Payment.findOne({ tranId: cleanTranId }).lean();
  return { order, payment };
}

/**
 * Optional Feature #1: Submits a 1-5 star review on a delivered order owned by the buyer.
 * Uses an atomic conditional update so an order can only be reviewed once.
 */
export async function submitOrderReview(
  orderId,
  payload,
  buyerEmail,
  {
    atomicSetReview = (id, email, reviewDoc) =>
      Order.findOneAndUpdate(
        {
          _id: id,
          buyerEmail: email,
          status: "delivered",
          $or: [{ review: null }, { review: { $exists: false } }],
        },
        { $set: { review: reviewDoc } },
        { new: true, runValidators: true }
      ).lean(),
    findOrderById = (id) => Order.findById(id).lean(),
  } = {}
) {
  if (!mongoose.Types.ObjectId.isValid(orderId)) {
    throw createHttpError(400, "Invalid order ID.", "INVALID_ID");
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw createHttpError(400, "Invalid review payload.", "VALIDATION_ERROR");
  }

  const rating = Number(payload.rating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    throw createHttpError(
      400,
      "Rating must be a whole number between 1 and 5.",
      "VALIDATION_ERROR"
    );
  }

  let comment = "";
  if (payload.comment !== undefined) {
    if (typeof payload.comment !== "string") {
      throw createHttpError(400, "Review comment must be text.", "VALIDATION_ERROR");
    }
    comment = payload.comment.trim();
    if (comment.length > 500) {
      throw createHttpError(
        400,
        "Review comment cannot exceed 500 characters.",
        "VALIDATION_ERROR"
      );
    }
  }

  const email = String(buyerEmail).toLowerCase().trim();
  const reviewDoc = {
    rating,
    comment,
    createdAt: new Date(),
  };

  const updated = await atomicSetReview(orderId, email, reviewDoc);
  if (updated) {
    return updated;
  }

  const existing = await findOrderById(orderId);
  if (!existing) {
    throw createHttpError(404, "Order not found.", "NOT_FOUND");
  }
  if (existing.buyerEmail !== email) {
    throw createHttpError(403, "You can only review your own orders.", "FORBIDDEN");
  }
  if (existing.status !== "delivered") {
    throw createHttpError(
      400,
      "Only delivered orders can be reviewed.",
      "ORDER_NOT_DELIVERED"
    );
  }
  throw createHttpError(
    400,
    "This order has already been reviewed.",
    "ALREADY_REVIEWED"
  );
}
