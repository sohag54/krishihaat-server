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
    tranQueryUrl: isLive
      ? "https://securepay.sslcommerz.com/validator/api/merchantTransIDvalidationAPI.php"
      : "https://sandbox.sslcommerz.com/validator/api/merchantTransIDvalidationAPI.php",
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

const DISTRICT_POSTCODES = {
  dhaka: "1000",
  chattogram: "4000",
  rajshahi: "6000",
  khulna: "9000",
  sylhet: "3100",
  barishal: "8200",
  rangpur: "5400",
  mymensingh: "2200",
  cumilla: "3500",
  bogura: "5800",
  dinajpur: "5200",
  jashore: "7400",
  chandpur: "3600",
  naogaon: "6500",
  satkhira: "9400",
};

export function resolveBangladeshPostcode(order) {
  const explicit =
    typeof order?.deliveryPostcode === "string" ? order.deliveryPostcode.trim() : "";
  if (/^\d{4}$/.test(explicit)) {
    return explicit;
  }

  const address = typeof order?.deliveryAddress === "string" ? order.deliveryAddress : "";
  const embedded = address.match(/\b(\d{4})\b/);
  if (embedded) {
    return embedded[1];
  }

  const districtKey = String(order?.deliveryDistrict || "").toLowerCase().trim();
  return DISTRICT_POSTCODES[districtKey] || "1000";
}

function assertRequiredOrderShipping(order) {
  const required = [
    ["buyerName", order?.buyerName],
    ["buyerEmail", order?.buyerEmail],
    ["buyerPhone", order?.buyerPhone],
    ["deliveryAddress", order?.deliveryAddress],
    ["deliveryDistrict", order?.deliveryDistrict],
  ];
  for (const [field, val] of required) {
    if (typeof val !== "string" || !val.trim()) {
      throw createHttpError(
        400,
        `${field} is required for payment initialization.`,
        "VALIDATION_ERROR"
      );
    }
  }
}

/**
 * Initiates a payment session with SSLCommerz and returns GatewayPageURL.
 */
export async function initSslCommerzPayment(
  order,
  { fetchImpl = fetch } = {}
) {
  assertRequiredOrderShipping(order);
  const { storeId, storePasswd } = getSslCredentials();
  const { initUrl } = getSslCommerzUrls();
  const serverUrl = (process.env.SERVER_URL?.trim() || "http://localhost:5000").replace(
    /\/$/,
    ""
  );
  const postcode = resolveBangladeshPostcode(order);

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
    cus_name: order.buyerName.trim(),
    cus_email: order.buyerEmail.trim(),
    cus_add1: order.deliveryAddress.trim(),
    cus_city: order.deliveryDistrict.trim(),
    cus_postcode: postcode,
    cus_country: "Bangladesh",
    cus_phone: order.buyerPhone.trim(),
    ship_name: order.buyerName.trim(),
    ship_add1: order.deliveryAddress.trim(),
    ship_city: order.deliveryDistrict.trim(),
    ship_postcode: postcode,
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
 * Calls SSLCommerz Validation API using val_id (for VALID/VALIDATED transactions).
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
 * Calls SSLCommerz Merchant Transaction ID Validation API (`tran_id` query)
 * to verify fail/cancel callbacks server-to-server rather than trusting browser POST fields.
 */
export async function querySslCommerzByTranId(
  tranId,
  { fetchImpl = fetch } = {}
) {
  if (!tranId || !String(tranId).trim()) {
    return null;
  }

  const { storeId, storePasswd } = getSslCredentials();
  const { tranQueryUrl } = getSslCommerzUrls();
  const url = `${tranQueryUrl}?tran_id=${encodeURIComponent(String(tranId).trim())}&store_id=${encodeURIComponent(storeId)}&store_passwd=${encodeURIComponent(storePasswd)}&format=json`;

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
 *
 * Security & Trusted Fields:
 * - Never trusts browser-submitted POST fields (`status`, `amount`, `tran_id`) alone.
 * - Queries SSLCommerz's server-to-server Transaction Query API (`merchantTransIDvalidationAPI.php`)
 *   with `tran_id` + server store credentials.
 * - Only mutates the DB when SSLCommerz authoritatively reports `FAILED` or `CANCELLED`
 *   (or `EXPIRED`/`UNATTEMPTED`) for that `tran_id` and `amount` (`BDT`), and never when
 *   SSLCommerz reports `VALID`/`VALIDATED` or `no_of_trans_found: 0` (forged/unknown).
 * - Conditionally updates ONLY `pending`/`unpaid` orders and non-VALID payment records.
 */
export async function handlePaymentFailureOrCancel(
  callbackBody,
  outcomeStatus,
  {
    findOrderByTranId = (tranId) => Order.findOne({ tranId }).lean(),
    queryGatewayByTranId = (tranId) => querySslCommerzByTranId(tranId),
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

  // Never overwrite already-paid or refund-pending orders
  if (order.paymentStatus === "paid" || order.paymentStatus === "refund_pending") {
    return `${clientUrl}/payment/success?tranId=${encodeURIComponent(tranId)}`;
  }

  // Server-to-server verification via SSLCommerz Transaction Query API
  let gatewayData = null;
  try {
    gatewayData = await queryGatewayByTranId(tranId);
  } catch {
    gatewayData = null;
  }

  const elements = Array.isArray(gatewayData?.element)
    ? gatewayData.element
    : gatewayData && typeof gatewayData === "object" && gatewayData.tran_id
      ? [gatewayData]
      : [];
  const matchingElements = elements.filter((el) => {
    const txCurrency = String(el?.currency_type || el?.currency || "").trim();
    return (
      el?.tran_id === order.tranId &&
      Number.isFinite(Number(el?.amount)) &&
      Number(el.amount) === order.totalAmount &&
      txCurrency === "BDT"
    );
  });

  // If gateway reports a VALID transaction, never mark failed/cancelled
  const hasValidGatewayTx = matchingElements.some(
    (el) => el?.status === "VALID" || el?.status === "VALIDATED"
  );
  if (hasValidGatewayTx) {
    return `${clientUrl}/payment/success?tranId=${encodeURIComponent(tranId)}`;
  }

  // Only mutate DB when SSLCommerz authoritatively confirms a non-valid terminal state
  // EXPIRED and UNATTEMPTED map to FAILED per Payment model enum ['VALID', 'FAILED', 'CANCELLED']
  const gatewayStatusMap = new Map([
    ["FAILED", "FAILED"],
    ["CANCELLED", "CANCELLED"],
    ["EXPIRED", "FAILED"],
    ["UNATTEMPTED", "FAILED"],
  ]);

  const confirmedFailure = matchingElements.find((el) =>
    gatewayStatusMap.has(String(el?.status || "").toUpperCase())
  );

  if (!confirmedFailure) {
    // Forged, malformed, missing-currency, or unverified callback — do NOT mutate order or payment
    return `${clientUrl}/payment/${routeSegment}?batchId=${order.batchId}&tranId=${encodeURIComponent(tranId)}`;
  }

  const authoritativePaymentStatus = gatewayStatusMap.get(
    String(confirmedFailure.status).toUpperCase()
  );
  const authoritativeSegment =
    authoritativePaymentStatus === "CANCELLED" ? "cancel" : "fail";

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
        status: authoritativePaymentStatus,
        cardType: String(confirmedFailure.card_type || callbackBody?.card_type || ""),
        buyerEmail: order.buyerEmail,
        operatorEmail: order.operatorEmail,
        cropName: order.cropName,
      });
    } catch (error) {
      if (error?.code !== 11000) {
        throw error;
      }
    }
  }

  return `${clientUrl}/payment/${authoritativeSegment}?batchId=${order.batchId}&tranId=${encodeURIComponent(tranId)}`;
}

/**
 * Returns payment history strictly for the authenticated buyer.
 */
export async function getMyPayments(buyerEmail) {
  return Payment.find({
    buyerEmail: String(buyerEmail).toLowerCase().trim(),
  })
    .sort({ createdAt: -1 })
    .lean();
}
