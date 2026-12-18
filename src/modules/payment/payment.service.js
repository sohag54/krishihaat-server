import mongoose from "mongoose";
import Batch from "../batch/batch.model.js";
import Order from "../order/order.model.js";
import Payment from "./payment.model.js";

function createHttpError(statusCode, message, code) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  return err;
}

function getSslCommerzUrls() {
  const isLive = process.env.SSLCOMMERZ_IS_LIVE === "true";
  return {
    initUrl: isLive
      ? "https://securepay.sslcommerz.com/gwprocess/v4/api.php"
      : "https://sandbox.sslcommerz.com/gwprocess/v4/api.php",
    validationUrl: isLive
      ? "https://securepay.sslcommerz.com/validator/api/validationserverAPI.php"
      : "https://sandbox.sslcommerz.com/validator/api/validationserverAPI.php",
  };
}

function getSslCredentials() {
  const storeId = process.env.SSLCOMMERZ_STORE_ID?.trim();
  const storePasswd = process.env.SSLCOMMERZ_STORE_PASSWD?.trim();
  if (!storeId || !storePasswd) {
    throw createHttpError(
      500,
      "SSLCommerz sandbox credentials are not configured on the server.",
      "PAYMENT_CONFIG_ERROR"
    );
  }
  return { storeId, storePasswd };
}

/**
 * Initiates a payment session with SSLCommerz and returns GatewayPageURL.
 */
export async function initSslCommerzPayment(
  order,
  { fetchImpl = fetch } = {}
) {
  const { storeId, storePasswd } = getSslCredentials();
  const { initUrl } = getSslCommerzUrls();
  const serverUrl = (process.env.SERVER_URL?.trim() || "http://localhost:5000").replace(
    /\/$/,
    ""
  );

  const formBody = new URLSearchParams({
    store_id: storeId,
    store_passwd: storePasswd,
    total_amount: String(order.totalAmount),
    currency: "BDT",
    tran_id: order.tranId,
    success_url: `${serverUrl}/api/payment/success`,
    fail_url: `${serverUrl}/api/payment/fail`,
    cancel_url: `${serverUrl}/api/payment/cancel`,
    shipping_method: "Courier",
    product_name: order.batchTitle,
    product_category: order.cropName,
    product_profile: "physical-goods",
    cus_name: order.buyerName,
    cus_email: order.buyerEmail,
    cus_add1: order.deliveryAddress,
    cus_city: order.deliveryDistrict,
    cus_country: "Bangladesh",
    cus_phone: order.buyerPhone,
    ship_name: order.buyerName,
    ship_add1: order.deliveryAddress,
    ship_city: order.deliveryDistrict,
    ship_country: "Bangladesh",
  });

  const response = await fetchImpl(initUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: formBody.toString(),
  });

  const data = await response.json();
  if (!response.ok || data?.status !== "SUCCESS" || !data?.GatewayPageURL) {
    throw createHttpError(
      502,
      data?.failedreason || "Failed to initialize SSLCommerz payment session.",
      "PAYMENT_INIT_FAILED"
    );
  }

  return data.GatewayPageURL;
}

/**
 * Calls SSLCommerz Validation API using val_id.
 */
export async function validateSslCommerzTransaction(
  valId,
  { fetchImpl = fetch } = {}
) {
  if (!valId || !String(valId).trim()) {
    return null;
  }

  const { storeId, storePasswd } = getSslCredentials();
  const { validationUrl } = getSslCommerzUrls();
  const url = `${validationUrl}?val_id=${encodeURIComponent(String(valId).trim())}&store_id=${encodeURIComponent(storeId)}&store_passwd=${encodeURIComponent(storePasswd)}&format=json`;

  const response = await fetchImpl(url, { method: "GET" });
  if (!response.ok) return null;
  return response.json();
}

/**
 * Processes SSLCommerz success callback with pre-transaction validation and
 * MongoDB ACID transaction (idempotency + atomic stock decrement + conditional
 * order transition + single-record conditional payment upsert).
 */
export async function handlePaymentSuccess(
  callbackBody,
  {
    findOrderByTranId = (tranId) => Order.findOne({ tranId }).lean(),
    validateTransaction = (valId) => validateSslCommerzTransaction(valId),
    runInTransaction = async (fn) => {
      const session = await mongoose.startSession();
      try {
        let result;
        await session.withTransaction(async () => {
          result = await fn(session);
        });
        return result;
      } finally {
        await session.endSession();
      }
    },
    txOps = null,
  } = {}
) {
  const clientUrl = (process.env.CLIENT_URL?.trim() || "http://localhost:3000").replace(
    /\/$/,
    ""
  );
  const tranId = String(callbackBody?.tran_id || "").trim();
  const valId = String(callbackBody?.val_id || "").trim();
  const cardType = String(callbackBody?.card_type || "").trim();

  if (!tranId) {
    return `${clientUrl}/payment/fail`;
  }

  const order = await findOrderByTranId(tranId);
  if (!order) {
    return `${clientUrl}/payment/fail?tranId=${encodeURIComponent(tranId)}`;
  }

  // Pre-transaction SSLCommerz validation (never hold DB transaction during HTTP I/O)
  const validated = await validateTransaction(valId);
  const isValidStatus =
    validated?.status === "VALID" || validated?.status === "VALIDATED";
  const isTranMatch = validated?.tran_id === order.tranId;
  const isCurrencyMatch = validated?.currency === "BDT";
  const isAmountMatch =
    Number.isFinite(Number(validated?.amount)) &&
    Number(validated.amount) === order.totalAmount;

  if (!validated || !isValidStatus || !isTranMatch || !isCurrencyMatch || !isAmountMatch) {
    return `${clientUrl}/payment/fail?batchId=${order.batchId}&tranId=${encodeURIComponent(tranId)}`;
  }

  const ops = txOps || {
    readOrder: (tId, session) => Order.findOne({ tranId: tId }).session(session).lean(),
    readPayment: (tId, session) => Payment.findOne({ tranId: tId }).session(session).lean(),
    decrementStock: (batchId, qty, session) =>
      Batch.findOneAndUpdate(
        { _id: batchId, status: "open", availableKg: { $gte: qty } },
        { $inc: { availableKg: -qty } },
        { new: true, session }
      ),
    transitionOrder: (orderId, tId, nextStatus, nextPaymentStatus, session) =>
      Order.findOneAndUpdate(
        {
          _id: orderId,
          tranId: tId,
          status: { $in: ["pending", "failed"] },
          paymentStatus: "unpaid",
        },
        { $set: { status: nextStatus, paymentStatus: nextPaymentStatus } },
        { new: true, session }
      ),
    upsertValidPayment: (tId, paymentDoc, session) =>
      Payment.findOneAndUpdate(
        { tranId: tId, status: { $ne: "VALID" } },
        { $set: paymentDoc },
        { upsert: true, new: true, session }
      ),
  };

  const outcome = await runInTransaction(async (session) => {
    // Step 1: Idempotency check
    const currentOrder = await ops.readOrder(tranId, session);
    const existingPayment = await ops.readPayment(tranId, session);

    if (
      currentOrder &&
      (currentOrder.paymentStatus === "paid" ||
        currentOrder.paymentStatus === "refund_pending" ||
        existingPayment?.status === "VALID")
    ) {
      return {
        alreadyProcessed: true,
        paymentStatus: currentOrder.paymentStatus,
      };
    }

    if (!currentOrder) {
      throw createHttpError(404, "Order not found in transaction.", "NOT_FOUND");
    }

    // Step 2: Atomic stock decrement (Challenge 4)
    const updatedBatch = await ops.decrementStock(
      currentOrder.batchId,
      currentOrder.quantityKg,
      session
    );

    // Step 3: Conditional order transition (must succeed to commit)
    const nextStatus = updatedBatch ? "confirmed" : "cancelled";
    const nextPaymentStatus = updatedBatch ? "paid" : "refund_pending";

    const updatedOrder = await ops.transitionOrder(
      currentOrder._id,
      tranId,
      nextStatus,
      nextPaymentStatus,
      session
    );

    if (!updatedOrder) {
      throw createHttpError(
        409,
        "Order transition conflict; rolling back stock and payment.",
        "ORDER_TRANSITION_CONFLICT"
      );
    }

    // Step 4: Conditional payment upsert preserving unique payments.tranId
    await ops.upsertValidPayment(
      tranId,
      {
        orderId: currentOrder._id,
        batchId: currentOrder.batchId,
        tranId,
        valId: String(validated.val_id || valId),
        amount: currentOrder.totalAmount,
        currency: "BDT",
        status: "VALID",
        cardType: String(validated.card_type || cardType || ""),
        buyerEmail: currentOrder.buyerEmail,
        operatorEmail: currentOrder.operatorEmail,
        cropName: currentOrder.cropName,
      },
      session
    );

    return {
      alreadyProcessed: false,
      paymentStatus: nextPaymentStatus,
    };
  });

  const refundQuery =
    outcome?.paymentStatus === "refund_pending" ? "&refundPending=true" : "";
  return `${clientUrl}/payment/success?tranId=${encodeURIComponent(tranId)}${refundQuery}`;
}

/**
 * Shared handler for SSLCommerz fail / cancel callbacks.
 * Conditionally updates ONLY pending/unpaid orders and non-VALID payment records.
 */
export async function handlePaymentFailureOrCancel(
  callbackBody,
  outcomeStatus,
  {
    findOrderByTranId = (tranId) => Order.findOne({ tranId }).lean(),
    markOrderFailed = (tranId) =>
      Order.findOneAndUpdate(
        { tranId, status: "pending", paymentStatus: "unpaid" },
        { $set: { status: "failed" } },
        { new: true }
      ),
    upsertNonValidPayment = (tranId, doc) =>
      Payment.findOneAndUpdate(
        { tranId, status: { $ne: "VALID" } },
        { $set: doc },
        { upsert: true, new: true }
      ),
  } = {}
) {
  const clientUrl = (process.env.CLIENT_URL?.trim() || "http://localhost:3000").replace(
    /\/$/,
    ""
  );
  const routeSegment = outcomeStatus === "CANCELLED" ? "cancel" : "fail";
  const tranId = String(callbackBody?.tran_id || "").trim();

  if (!tranId) {
    return `${clientUrl}/payment/${routeSegment}`;
  }

  const order = await findOrderByTranId(tranId);
  if (!order) {
    return `${clientUrl}/payment/${routeSegment}?tranId=${encodeURIComponent(tranId)}`;
  }

  // Only transition pending/unpaid orders; never overwrite paid/confirmed/refund_pending
  const updatedOrder = await markOrderFailed(tranId);
  if (updatedOrder) {
    try {
      await upsertNonValidPayment(tranId, {
        orderId: order._id,
        batchId: order.batchId,
        tranId,
        valId: "",
        amount: order.totalAmount,
        currency: "BDT",
        status: outcomeStatus,
        cardType: String(callbackBody?.card_type || ""),
        buyerEmail: order.buyerEmail,
        operatorEmail: order.operatorEmail,
        cropName: order.cropName,
      });
    } catch (error) {
      // If a VALID record already exists, unique tranId triggers E11000 — safely ignore
      if (error?.code !== 11000) {
        throw error;
      }
    }
  }

  return `${clientUrl}/payment/${routeSegment}?batchId=${order.batchId}&tranId=${encodeURIComponent(tranId)}`;
}
