import http from "node:http";
import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import app from "../src/app.js";
import { createPreOrder, calculateOrderTotal } from "../src/modules/order/order.service.js";
import {
  handlePaymentFailureOrCancel,
  handlePaymentSuccess,
  initSslCommerzPayment,
  resolveBangladeshPostcode,
} from "../src/modules/payment/payment.service.js";

const SAMPLE_BATCH = {
  _id: new mongoose.Types.ObjectId(),
  title: "Rajshahi Himsagar Mango",
  cropName: "Himsagar Mango",
  image: "https://example.com/mango.jpg",
  harvestDate: new Date(Date.now() + 7 * 86400000),
  operatorEmail: "Farmer@Example.com",
  farmName: "Barind Growers",
  pricePerKg: 120,
  minOrderKg: 5,
  availableKg: 20,
  deliveryCharge: 80,
  status: "open",
};

const BUYER_USER = {
  name: "City Buyer",
  email: "Buyer@Example.com",
};

test("[MOCKED DB] createPreOrder calculates totalAmount on server, copies operatorEmail, and ignores client price", async () => {
  assert.equal(calculateOrderTotal(10, 120, 80), 1280);

  let savedOrder = null;
  const result = await createPreOrder(
    {
      batchId: String(SAMPLE_BATCH._id),
      quantityKg: 10,
      pricePerKg: 1, // Tampered client value must be ignored
      totalAmount: 1, // Tampered client value must be ignored
      operatorEmail: "attacker@example.com", // Must be ignored
      buyerPhone: "01711111111",
      deliveryDistrict: "Dhaka",
      deliveryAddress: "House 12, Dhanmondi",
    },
    BUYER_USER,
    {
      findBatchById: async () => SAMPLE_BATCH,
      createOrderRecord: async (doc) => {
        savedOrder = { _id: new mongoose.Types.ObjectId(), ...doc };
        return savedOrder;
      },
      initPayment: async () => "https://sandbox.sslcommerz.com/gw/123",
    }
  );

  assert.equal(savedOrder.totalAmount, 1280);
  assert.equal(savedOrder.operatorEmail, "farmer@example.com");
  assert.equal(savedOrder.buyerEmail, "buyer@example.com");
  assert.equal(savedOrder.status, "pending");
  assert.equal(savedOrder.paymentStatus, "unpaid");
  assert.ok(savedOrder.tranId.startsWith("KH-"));
  assert.equal(result.gatewayUrl, "https://sandbox.sslcommerz.com/gw/123");
});

test("[MOCKED DB] createPreOrder rejects float quantities, < minOrderKg, > availableKg, sold-out, closed, and past harvest", async () => {
  const basePayload = {
    batchId: String(SAMPLE_BATCH._id),
    buyerPhone: "01711111111",
    deliveryDistrict: "Dhaka",
    deliveryAddress: "Dhanmondi",
  };

  await assert.rejects(
    () => createPreOrder({ ...basePayload, quantityKg: 5.5 }, BUYER_USER, { findBatchById: async () => SAMPLE_BATCH }),
    (err) => err.statusCode === 400 && err.code === "INVALID_QUANTITY"
  );

  await assert.rejects(
    () => createPreOrder({ ...basePayload, quantityKg: 2 }, BUYER_USER, { findBatchById: async () => SAMPLE_BATCH }),
    (err) => err.statusCode === 400 && err.code === "MIN_ORDER_NOT_MET"
  );

  await assert.rejects(
    () => createPreOrder({ ...basePayload, quantityKg: 25 }, BUYER_USER, { findBatchById: async () => SAMPLE_BATCH }),
    (err) => err.statusCode === 400 && err.code === "INSUFFICIENT_STOCK"
  );

  await assert.rejects(
    () =>
      createPreOrder(
        { ...basePayload, quantityKg: 5 },
        BUYER_USER,
        { findBatchById: async () => ({ ...SAMPLE_BATCH, availableKg: 0 }) }
      ),
    (err) => err.statusCode === 400 && err.code === "SOLD_OUT"
  );

  await assert.rejects(
    () =>
      createPreOrder(
        { ...basePayload, quantityKg: 5 },
        BUYER_USER,
        { findBatchById: async () => ({ ...SAMPLE_BATCH, status: "dispatched" }) }
      ),
    (err) => err.statusCode === 400 && err.code === "BATCH_NOT_OPEN"
  );

  await assert.rejects(
    () =>
      createPreOrder(
        { ...basePayload, quantityKg: 5 },
        BUYER_USER,
        {
          findBatchById: async () => ({
            ...SAMPLE_BATCH,
            harvestDate: new Date(Date.now() - 10000),
          }),
        }
      ),
    (err) => err.statusCode === 400 && err.code === "HARVEST_PASSED"
  );
});

test("[MOCKED DB] handlePaymentSuccess rejects invalid val_id, wrong amount, wrong currency, and mismatched tran_id", async () => {
  const order = {
    _id: new mongoose.Types.ObjectId(),
    batchId: SAMPLE_BATCH._id,
    tranId: "KH-TEST-1",
    totalAmount: 1280,
    quantityKg: 10,
    status: "pending",
    paymentStatus: "unpaid",
  };

  let txCalled = false;
  const cases = [
    { status: "INVALID", tran_id: "KH-TEST-1", currency: "BDT", amount: "1280" },
    { status: "VALID", tran_id: "KH-TEST-1", currency: "USD", amount: "1280" },
    { status: "VALID", tran_id: "KH-TEST-1", currency: "BDT", amount: "500" },
    { status: "VALID", tran_id: "KH-OTHER", currency: "BDT", amount: "1280" },
  ];

  for (const mockVal of cases) {
    const redirect = await handlePaymentSuccess(
      { tran_id: "KH-TEST-1", val_id: "VAL-1" },
      {
        findOrderByTranId: async () => order,
        validateTransaction: async () => mockVal,
        runInTransaction: async () => {
          txCalled = true;
        },
      }
    );
    assert.ok(redirect.includes("/payment/fail"));
    assert.equal(txCalled, false);
  }
});

test("[MOCKED DB] Payment lifecycle: duplicate success, fail/cancel->success promotion, success->fail/cancel protection, overselling, and rollback", async () => {
  const orderId = new mongoose.Types.ObjectId();
  const batchId = SAMPLE_BATCH._id;

  // In-memory simulated state inside transaction
  const makeState = (initial) => ({
    order: {
      _id: orderId,
      batchId,
      tranId: "KH-LIFE-1",
      totalAmount: 1280,
      quantityKg: 10,
      buyerEmail: "buyer@example.com",
      operatorEmail: "farmer@example.com",
      cropName: "Himsagar Mango",
      status: initial.orderStatus,
      paymentStatus: initial.paymentStatus,
    },
    payment: initial.paymentStatusRecord
      ? { tranId: "KH-LIFE-1", status: initial.paymentStatusRecord }
      : null,
    availableKg: initial.availableKg,
  });

  const makeTxRunner = (state, { failOrderTransition = false } = {}) => {
    const snapshot = structuredClone(state);
    return {
      runInTransaction: async (fn) => {
        try {
          return await fn({});
        } catch (err) {
          // Simulate MongoDB transaction rollback
          state.order = snapshot.order;
          state.payment = snapshot.payment;
          state.availableKg = snapshot.availableKg;
          throw err;
        }
      },
      txOps: {
        readOrder: async () => state.order,
        readPayment: async () => state.payment,
        decrementStock: async (_bId, qty) => {
          if (state.availableKg >= qty) {
            state.availableKg -= qty;
            return { _id: batchId, availableKg: state.availableKg };
          }
          return null;
        },
        transitionOrder: async (_oId, _tId, nextStatus, nextPaymentStatus) => {
          if (failOrderTransition) return null;
          if (
            !["pending", "failed"].includes(state.order.status) ||
            state.order.paymentStatus !== "unpaid"
          ) {
            return null;
          }
          state.order.status = nextStatus;
          state.order.paymentStatus = nextPaymentStatus;
          return state.order;
        },
        upsertValidPayment: async (_tId, doc) => {
          if (state.payment?.status === "VALID") {
            const err = new Error("E11000");
            err.code = 11000;
            throw err;
          }
          state.payment = doc;
          return state.payment;
        },
      },
    };
  };

  const validSsl = async () => ({
    status: "VALID",
    tran_id: "KH-LIFE-1",
    currency: "BDT",
    amount: "1280",
    val_id: "VAL-123",
    card_type: "bKash",
  });

  // 1. Fail followed by Valid Success -> promotes FAILED to VALID and confirms order
  const s1 = makeState({
    orderStatus: "failed",
    paymentStatus: "unpaid",
    paymentStatusRecord: "FAILED",
    availableKg: 20,
  });
  const r1 = await handlePaymentSuccess(
    { tran_id: "KH-LIFE-1", val_id: "VAL-123" },
    { findOrderByTranId: async () => s1.order, validateTransaction: validSsl, ...makeTxRunner(s1) }
  );
  assert.ok(r1.endsWith("/payment/success?tranId=KH-LIFE-1"));
  assert.equal(s1.order.status, "confirmed");
  assert.equal(s1.order.paymentStatus, "paid");
  assert.equal(s1.payment.status, "VALID");
  assert.equal(s1.availableKg, 10);

  // 2. Duplicate Success callback -> idempotent, stock NOT decremented again
  const r2 = await handlePaymentSuccess(
    { tran_id: "KH-LIFE-1", val_id: "VAL-123" },
    { findOrderByTranId: async () => s1.order, validateTransaction: validSsl, ...makeTxRunner(s1) }
  );
  assert.ok(r2.endsWith("/payment/success?tranId=KH-LIFE-1"));
  assert.equal(s1.availableKg, 10);

  // 3. Cancel followed by Valid Success -> promotes CANCELLED to VALID
  const s2 = makeState({
    orderStatus: "failed",
    paymentStatus: "unpaid",
    paymentStatusRecord: "CANCELLED",
    availableKg: 10,
  });
  await handlePaymentSuccess(
    { tran_id: "KH-LIFE-1", val_id: "VAL-123" },
    { findOrderByTranId: async () => s2.order, validateTransaction: validSsl, ...makeTxRunner(s2) }
  );
  assert.equal(s2.order.status, "confirmed");
  assert.equal(s2.payment.status, "VALID");
  assert.equal(s2.availableKg, 0);

  // 4. Success followed by Fail / Cancel -> must NEVER overwrite confirmed/paid order or VALID payment
  let upsertCalledAfterPaid = false;
  const failAfterSuccess = await handlePaymentFailureOrCancel(
    { tran_id: "KH-LIFE-1" },
    "FAILED",
    {
      findOrderByTranId: async () => s2.order,
      markOrderFailed: async () => null, // Conditional { status: 'pending', paymentStatus: 'unpaid' } does not match
      upsertNonValidPayment: async () => {
        upsertCalledAfterPaid = true;
      },
    }
  );
  assert.ok(failAfterSuccess.includes("/payment/success"));
  assert.equal(upsertCalledAfterPaid, false);
  assert.equal(s2.order.status, "confirmed");
  assert.equal(s2.order.paymentStatus, "paid");

  // 5. Concurrent last-stock purchase (availableKg: 0) -> cancelled / refund_pending with VALID payment preserved
  const s3 = makeState({
    orderStatus: "pending",
    paymentStatus: "unpaid",
    availableKg: 0,
  });
  const r3 = await handlePaymentSuccess(
    { tran_id: "KH-LIFE-1", val_id: "VAL-123" },
    { findOrderByTranId: async () => s3.order, validateTransaction: validSsl, ...makeTxRunner(s3) }
  );
  assert.ok(r3.includes("refundPending=true"));
  assert.equal(s3.order.status, "cancelled");
  assert.equal(s3.order.paymentStatus, "refund_pending");
  assert.equal(s3.payment.status, "VALID");

  // 6. Transaction rollback when conditional order transition fails -> stock & payment rolled back
  const s4 = makeState({
    orderStatus: "pending",
    paymentStatus: "unpaid",
    availableKg: 15,
  });
  await assert.rejects(
    () =>
      handlePaymentSuccess(
        { tran_id: "KH-LIFE-1", val_id: "VAL-123" },
        {
          findOrderByTranId: async () => s4.order,
          validateTransaction: validSsl,
          ...makeTxRunner(s4, { failOrderTransition: true }),
        }
      ),
    (err) => err.code === "ORDER_TRANSITION_CONFLICT"
  );
  assert.equal(s4.availableKg, 15, "Stock decrement must be rolled back");
  assert.equal(s4.payment, null, "Payment must not be inserted on rollback");
});

test("[MOCKED DB] createPreOrder marks order failed on SSLCommerz init failure and retry generates a new tranId", async () => {
  let failedOrderId = null;
  const createdOrders = [];

  await assert.rejects(
    () =>
      createPreOrder(
        {
          batchId: String(SAMPLE_BATCH._id),
          quantityKg: 5,
          buyerPhone: "01711111111",
          deliveryDistrict: "Dhaka",
          deliveryAddress: "Dhanmondi",
        },
        BUYER_USER,
        {
          findBatchById: async () => SAMPLE_BATCH,
          createOrderRecord: async (doc) => {
            const saved = { _id: new mongoose.Types.ObjectId(), ...doc };
            createdOrders.push(saved);
            return saved;
          },
          markOrderInitFailed: async (id) => {
            failedOrderId = id;
          },
          initPayment: async () => {
            const err = new Error("Gateway timeout");
            err.statusCode = 502;
            err.code = "PAYMENT_INIT_FAILED";
            throw err;
          },
        }
      ),
    (err) => err.code === "PAYMENT_INIT_FAILED"
  );

  assert.equal(String(failedOrderId), String(createdOrders[0]._id));

  // Retry creates a fresh order with a distinct tranId
  const retryRes = await createPreOrder(
    {
      batchId: String(SAMPLE_BATCH._id),
      quantityKg: 5,
      buyerPhone: "01711111111",
      deliveryDistrict: "Dhaka",
      deliveryAddress: "Dhanmondi",
    },
    BUYER_USER,
    {
      findBatchById: async () => SAMPLE_BATCH,
      createOrderRecord: async (doc) => {
        const saved = { _id: new mongoose.Types.ObjectId(), ...doc };
        createdOrders.push(saved);
        return saved;
      },
      initPayment: async () => "https://sandbox.sslcommerz.com/gw/retry",
    }
  );

  assert.equal(createdOrders.length, 2);
  assert.notEqual(createdOrders[0].tranId, createdOrders[1].tranId);
  assert.equal(retryRes.gatewayUrl, "https://sandbox.sslcommerz.com/gw/retry");
});

test("[MOCKED GATEWAY] handlePaymentFailureOrCancel rejects forged, malformed, unknown, and VALID-gateway callbacks", async () => {
  const pendingOrder = {
    _id: new mongoose.Types.ObjectId(),
    batchId: SAMPLE_BATCH._id,
    tranId: "KH-FAIL-1",
    totalAmount: 680,
    status: "pending",
    paymentStatus: "unpaid",
    buyerEmail: "buyer@example.com",
    operatorEmail: "farmer@example.com",
    cropName: "Himsagar Mango",
  };

  let mutatedOrder = false;
  let mutatedPayment = false;

  // 1. Malformed (missing tran_id) & unknown tran_id -> no DB mutation
  const malformed = await handlePaymentFailureOrCancel({}, "FAILED", {
    findOrderByTranId: async () => null,
    markOrderFailed: async () => {
      mutatedOrder = true;
    },
  });
  assert.ok(malformed.endsWith("/payment/fail"));
  assert.equal(mutatedOrder, false);

  // 2. Forged browser POST where gateway reports no_of_trans_found: 0 -> no DB mutation
  const forged = await handlePaymentFailureOrCancel({ tran_id: "KH-FAIL-1" }, "FAILED", {
    findOrderByTranId: async () => pendingOrder,
    queryGatewayByTranId: async () => ({ APIConnect: "DONE", no_of_trans_found: 0, element: [] }),
    markOrderFailed: async () => {
      mutatedOrder = true;
      return pendingOrder;
    },
    upsertNonValidPayment: async () => {
      mutatedPayment = true;
    },
  });
  assert.ok(forged.includes("/payment/fail"));
  assert.equal(mutatedOrder, false);
  assert.equal(mutatedPayment, false);

  // 3. Gateway reports VALID transaction -> never mark failed, redirect to success
  const validOnGateway = await handlePaymentFailureOrCancel({ tran_id: "KH-FAIL-1" }, "CANCELLED", {
    findOrderByTranId: async () => pendingOrder,
    queryGatewayByTranId: async () => ({
      element: [{ status: "VALID", tran_id: "KH-FAIL-1", amount: "680", currency_type: "BDT" }],
    }),
    markOrderFailed: async () => {
      mutatedOrder = true;
      return pendingOrder;
    },
  });
  assert.ok(validOnGateway.includes("/payment/success"));
  assert.equal(mutatedOrder, false);

  // 4. Authoritatively confirmed FAILED by gateway -> marks failed & logs FAILED; repeat is safe
  let failWrites = 0;
  const confirmedFail = await handlePaymentFailureOrCancel({ tran_id: "KH-FAIL-1" }, "FAILED", {
    findOrderByTranId: async () => pendingOrder,
    queryGatewayByTranId: async () => ({
      element: [{ status: "FAILED", tran_id: "KH-FAIL-1", amount: "680", currency_type: "BDT" }],
    }),
    markOrderFailed: async () => {
      failWrites += 1;
      return { ...pendingOrder, status: "failed" };
    },
    upsertNonValidPayment: async () => {
      mutatedPayment = true;
    },
  });
  assert.ok(confirmedFail.includes("/payment/fail"));
  assert.equal(failWrites, 1);
  assert.equal(mutatedPayment, true);
});

test("[MOCKED ATOMIC CONCURRENCY] Two distinct orders competing for exact last stock via Promise.all", async () => {
  // Note: Simulates atomic conditional stock decrement & transaction serialization;
  // this mocked test does NOT replace a real MongoDB replica-set integration test.
  const batchId = SAMPLE_BATCH._id;
  let batchAvailableKg = 5;

  const orders = new Map([
    [
      "KH-RACE-A",
      {
        _id: new mongoose.Types.ObjectId(),
        batchId,
        tranId: "KH-RACE-A",
        totalAmount: 680,
        quantityKg: 5,
        buyerEmail: "buyerA@example.com",
        operatorEmail: "farmer@example.com",
        cropName: "Himsagar Mango",
        status: "pending",
        paymentStatus: "unpaid",
      },
    ],
    [
      "KH-RACE-B",
      {
        _id: new mongoose.Types.ObjectId(),
        batchId,
        tranId: "KH-RACE-B",
        totalAmount: 680,
        quantityKg: 5,
        buyerEmail: "buyerB@example.com",
        operatorEmail: "farmer@example.com",
        cropName: "Himsagar Mango",
        status: "pending",
        paymentStatus: "unpaid",
      },
    ],
  ]);
  const payments = new Map();

  // Serialize transactions to mirror MongoDB document write-lock behavior while yielding asynchronously
  let lock = Promise.resolve();
  const runSerializedTx = (fn) => {
    const run = lock.then(() => fn({}));
    lock = run.catch(() => {});
    return run;
  };

  const sharedDeps = (tranId) => ({
    findOrderByTranId: async () => orders.get(tranId),
    validateTransaction: async (valId) => ({
      status: "VALID",
      tran_id: tranId,
      currency: "BDT",
      amount: "680",
      val_id: valId,
      card_type: "bKash",
    }),
    runInTransaction: runSerializedTx,
    txOps: {
      readOrder: async (tId) => orders.get(tId),
      readPayment: async (tId) => payments.get(tId) || null,
      decrementStock: async (_bId, qty) => {
        await Promise.resolve(); // Force async yield between concurrent handlers
        if (batchAvailableKg >= qty) {
          batchAvailableKg -= qty;
          return { _id: batchId, availableKg: batchAvailableKg };
        }
        return null;
      },
      transitionOrder: async (_oId, tId, nextStatus, nextPaymentStatus) => {
        const o = orders.get(tId);
        if (!o || !["pending", "failed"].includes(o.status) || o.paymentStatus !== "unpaid") {
          return null;
        }
        o.status = nextStatus;
        o.paymentStatus = nextPaymentStatus;
        return o;
      },
      upsertValidPayment: async (tId, doc) => {
        payments.set(tId, doc);
        return doc;
      },
    },
  });

  const [redirectA, redirectB] = await Promise.all([
    handlePaymentSuccess({ tran_id: "KH-RACE-A", val_id: "VAL-A" }, sharedDeps("KH-RACE-A")),
    handlePaymentSuccess({ tran_id: "KH-RACE-B", val_id: "VAL-B" }, sharedDeps("KH-RACE-B")),
  ]);

  assert.equal(batchAvailableKg, 0, "Stock must be 0 and never negative");
  const allOrders = [orders.get("KH-RACE-A"), orders.get("KH-RACE-B")];
  const confirmed = allOrders.filter((o) => o.status === "confirmed" && o.paymentStatus === "paid");
  const refunded = allOrders.filter(
    (o) => o.status === "cancelled" && o.paymentStatus === "refund_pending"
  );
  assert.equal(confirmed.length, 1);
  assert.equal(refunded.length, 1);
  assert.equal(payments.get("KH-RACE-A")?.status, "VALID");
  assert.equal(payments.get("KH-RACE-B")?.status, "VALID");
  assert.notEqual(redirectA.includes("refundPending=true"), redirectB.includes("refundPending=true"));

  // Duplicate concurrent callbacks for the winning order must not decrement stock again
  await Promise.all([
    handlePaymentSuccess({ tran_id: "KH-RACE-A", val_id: "VAL-A" }, sharedDeps("KH-RACE-A")),
    handlePaymentSuccess({ tran_id: "KH-RACE-A", val_id: "VAL-A" }, sharedDeps("KH-RACE-A")),
  ]);
  assert.equal(batchAvailableKg, 0);
});

test("[MOCKED GATEWAY] Regression: authoritative gateway status, strict BDT currency, duplicate fail/cancel, and VALID protection", async () => {
  const pendingOrder = {
    _id: new mongoose.Types.ObjectId(),
    batchId: SAMPLE_BATCH._id,
    tranId: "KH-REG-1",
    totalAmount: 680,
    status: "pending",
    paymentStatus: "unpaid",
    buyerEmail: "buyer@example.com",
    operatorEmail: "farmer@example.com",
    cropName: "Himsagar Mango",
  };

  // 1. /cancel callback with authoritative FAILED -> stores FAILED and redirects to /payment/fail
  let storedDoc = null;
  const cancelGotFailed = await handlePaymentFailureOrCancel({ tran_id: "KH-REG-1" }, "CANCELLED", {
    findOrderByTranId: async () => pendingOrder,
    queryGatewayByTranId: async () => ({
      element: [{ status: "FAILED", tran_id: "KH-REG-1", amount: "680", currency_type: "BDT" }],
    }),
    markOrderFailed: async () => ({ ...pendingOrder, status: "failed" }),
    upsertNonValidPayment: async (_tId, doc) => {
      storedDoc = doc;
      return doc;
    },
  });
  assert.equal(storedDoc.status, "FAILED");
  assert.ok(cancelGotFailed.includes("/payment/fail"));

  // 2. /fail callback with authoritative CANCELLED -> stores CANCELLED and redirects to /payment/cancel
  storedDoc = null;
  const failGotCancelled = await handlePaymentFailureOrCancel({ tran_id: "KH-REG-1" }, "FAILED", {
    findOrderByTranId: async () => pendingOrder,
    queryGatewayByTranId: async () => ({
      element: [{ status: "CANCELLED", tran_id: "KH-REG-1", amount: "680", currency_type: "BDT" }],
    }),
    markOrderFailed: async () => ({ ...pendingOrder, status: "failed" }),
    upsertNonValidPayment: async (_tId, doc) => {
      storedDoc = doc;
      return doc;
    },
  });
  assert.equal(storedDoc.status, "CANCELLED");
  assert.ok(failGotCancelled.includes("/payment/cancel"));

  // 3. EXPIRED and UNATTEMPTED map to FAILED per Payment model enum
  for (const gwStatus of ["EXPIRED", "UNATTEMPTED"]) {
    storedDoc = null;
    await handlePaymentFailureOrCancel({ tran_id: "KH-REG-1" }, "CANCELLED", {
      findOrderByTranId: async () => pendingOrder,
      queryGatewayByTranId: async () => ({
        element: [{ status: gwStatus, tran_id: "KH-REG-1", amount: "680", currency_type: "BDT" }],
      }),
      markOrderFailed: async () => ({ ...pendingOrder, status: "failed" }),
      upsertNonValidPayment: async (_tId, doc) => {
        storedDoc = doc;
        return doc;
      },
    });
    assert.equal(storedDoc.status, "FAILED");
  }

  // 4. Reject missing currency, USD currency, wrong amount, wrong tran_id, and unknown status
  const invalidGatewayPayloads = [
    { status: "FAILED", tran_id: "KH-REG-1", amount: "680" }, // missing currency_type
    { status: "FAILED", tran_id: "KH-REG-1", amount: "680", currency_type: "USD" },
    { status: "FAILED", tran_id: "KH-REG-1", amount: "100", currency_type: "BDT" },
    { status: "FAILED", tran_id: "KH-OTHER", amount: "680", currency_type: "BDT" },
    { status: "UNKNOWN_STATUS", tran_id: "KH-REG-1", amount: "680", currency_type: "BDT" },
  ];

  for (const badEl of invalidGatewayPayloads) {
    let mutated = false;
    await handlePaymentFailureOrCancel({ tran_id: "KH-REG-1" }, "FAILED", {
      findOrderByTranId: async () => pendingOrder,
      queryGatewayByTranId: async () => ({ element: [badEl] }),
      markOrderFailed: async () => {
        mutated = true;
        return pendingOrder;
      },
      upsertNonValidPayment: async () => {
        mutated = true;
      },
    });
    assert.equal(mutated, false, `Must not mutate DB for payload: ${JSON.stringify(badEl)}`);
  }

  // 5. Duplicate verified fail/cancel callback when order is already 'failed' -> no duplicate write
  let paymentUpserts = 0;
  await handlePaymentFailureOrCancel({ tran_id: "KH-REG-1" }, "FAILED", {
    findOrderByTranId: async () => ({ ...pendingOrder, status: "failed" }),
    queryGatewayByTranId: async () => ({
      element: [{ status: "FAILED", tran_id: "KH-REG-1", amount: "680", currency_type: "BDT" }],
    }),
    markOrderFailed: async () => null, // { status: 'pending', paymentStatus: 'unpaid' } does not match
    upsertNonValidPayment: async () => {
      paymentUpserts += 1;
    },
  });
  assert.equal(paymentUpserts, 0);

  // 6. Existing VALID payment protection (E11000 ignored safely if VALID exists)
  const validProtected = await handlePaymentFailureOrCancel({ tran_id: "KH-REG-1" }, "FAILED", {
    findOrderByTranId: async () => pendingOrder,
    queryGatewayByTranId: async () => ({
      element: [{ status: "FAILED", tran_id: "KH-REG-1", amount: "680", currency_type: "BDT" }],
    }),
    markOrderFailed: async () => ({ ...pendingOrder, status: "failed" }),
    upsertNonValidPayment: async () => {
      const err = new Error("E11000");
      err.code = 11000;
      throw err;
    },
  });
  assert.ok(validProtected.includes("/payment/fail"));
});

test("[MOCKED GATEWAY] initSslCommerzPayment includes ship_postcode, cus_postcode, and validates required shipping fields", async () => {
  assert.equal(
    resolveBangladeshPostcode({ deliveryAddress: "Dhanmondi, Dhaka 1209", deliveryDistrict: "Dhaka" }),
    "1209"
  );
  assert.equal(
    resolveBangladeshPostcode({ deliveryAddress: "Charghat", deliveryDistrict: "Rajshahi" }),
    "6000"
  );

  // Rejects missing deliveryAddress before calling SSLCommerz
  await assert.rejects(
    () =>
      initSslCommerzPayment({
        tranId: "KH-SHIP-ERR",
        totalAmount: 500,
        batchTitle: "Mango",
        cropName: "Mango",
        buyerName: "Buyer",
        buyerEmail: "buyer@example.com",
        buyerPhone: "01700000000",
        deliveryAddress: "   ",
        deliveryDistrict: "Dhaka",
      }),
    (err) => err.statusCode === 400 && err.code === "VALIDATION_ERROR"
  );

  const prevId = process.env.SSLCOMMERZ_STORE_ID;
  const prevPass = process.env.SSLCOMMERZ_STORE_PASSWD;
  process.env.SSLCOMMERZ_STORE_ID = "test_store";
  process.env.SSLCOMMERZ_STORE_PASSWD = "test_pass";

  try {
    let capturedBody = "";
    const url = await initSslCommerzPayment(
      {
        tranId: "KH-SHIP-OK",
        totalAmount: 680,
        batchTitle: "Rajshahi Himsagar Mango",
        cropName: "Himsagar Mango",
        buyerName: "Nadia Rahman",
        buyerEmail: "buyer@krishihaat.demo",
        buyerPhone: "01700000005",
        deliveryAddress: "Dhanmondi 27, Dhaka 1209",
        deliveryDistrict: "Dhaka",
      },
      {
        fetchImpl: async (_endpoint, opts) => {
          capturedBody = opts.body;
          return {
            ok: true,
            json: async () => ({
              status: "SUCCESS",
              GatewayPageURL: "https://sandbox.sslcommerz.com/EasyCheckOut/test123",
            }),
          };
        },
      }
    );

    const params = new URLSearchParams(capturedBody);
    assert.equal(params.get("ship_name"), "Nadia Rahman");
    assert.equal(params.get("ship_add1"), "Dhanmondi 27, Dhaka 1209");
    assert.equal(params.get("ship_city"), "Dhaka");
    assert.equal(params.get("ship_postcode"), "1209");
    assert.equal(params.get("ship_country"), "Bangladesh");
    assert.equal(params.get("cus_postcode"), "1209");
    assert.equal(url, "https://sandbox.sslcommerz.com/EasyCheckOut/test123");
  } finally {
    if (prevId === undefined) delete process.env.SSLCOMMERZ_STORE_ID;
    else process.env.SSLCOMMERZ_STORE_ID = prevId;
    if (prevPass === undefined) delete process.env.SSLCOMMERZ_STORE_PASSWD;
    else process.env.SSLCOMMERZ_STORE_PASSWD = prevPass;
  }
});

test("CORS exempts only SSLCommerz POST callback routes and blocks unauthorized origins elsewhere", async () => {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. SSLCommerz POST callbacks with Origin: https://sandbox.sslcommerz.com bypass global CORS rejection
    for (const path of ["/api/payment/success", "/api/payment/fail", "/api/payment/cancel"]) {
      const res = await fetch(`${baseUrl}${path}`, {
        method: "POST",
        redirect: "manual",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Origin: "https://sandbox.sslcommerz.com",
        },
        body: "",
      });
      assert.equal(res.status, 303, `${path} should reach payment controller and redirect (303)`);
      assert.ok(
        res.headers.get("location")?.includes("/payment/"),
        `${path} should redirect to client payment status page`
      );
    }

    // 2. /api/payment/ipn POST with SSLCommerz origin is not blocked by CORS (reaches 404, not 500 CORS)
    const ipnRes = await fetch(`${baseUrl}/api/payment/ipn`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Origin: "https://sandbox.sslcommerz.com",
      },
      body: "",
    });
    assert.equal(ipnRes.status, 404);

    // 3. Normal API routes still reject unauthorized origins (including sandbox.sslcommerz.com)
    for (const [method, path, origin] of [
      ["GET", "/api/health", "https://evil.example"],
      ["GET", "/api/payment/my", "https://sandbox.sslcommerz.com"],
      ["POST", "/api/orders", "https://evil.example"],
    ]) {
      const res = await fetch(`${baseUrl}${path}`, {
        method,
        headers: { Origin: origin },
      });
      const body = await res.json();
      assert.equal(res.status, 500);
      assert.match(body.message, /CORS policy blocked origin/);
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("[MOCKED GATEWAY] handlePaymentFailureOrCancel supports flat SSLCommerz responses and preserves strict validation", async () => {
  const baseOrder = {
    _id: new mongoose.Types.ObjectId(),
    batchId: SAMPLE_BATCH._id,
    tranId: "KH-FLAT-1",
    totalAmount: 710,
    status: "pending",
    paymentStatus: "unpaid",
    buyerEmail: "buyer@example.com",
    operatorEmail: "farmer@example.com",
    cropName: "Himsagar Mango",
  };

  // 1. Flat response with currency="BDT", empty currency_type="", status="FAILED" (even via /cancel -> stays FAILED)
  let orderMutated = 0;
  let storedPayment = null;
  const flatFailedRedirect = await handlePaymentFailureOrCancel(
    { tran_id: "KH-FLAT-1", card_type: "BKASH-BKash" },
    "CANCELLED",
    {
      findOrderByTranId: async () => ({ ...baseOrder }),
      queryGatewayByTranId: async () => ({
        APIConnect: "DONE",
        status: "FAILED",
        tran_id: "KH-FLAT-1",
        amount: "710.00",
        currency: "BDT",
        currency_type: "",
      }),
      markOrderFailed: async () => {
        orderMutated += 1;
        return { ...baseOrder, status: "failed" };
      },
      upsertNonValidPayment: async (_tId, doc) => {
        storedPayment = doc;
        return doc;
      },
    }
  );
  assert.equal(orderMutated, 1);
  assert.equal(storedPayment.status, "FAILED");
  assert.equal(storedPayment.currency, "BDT");
  assert.ok(flatFailedRedirect.includes("/payment/fail"));

  // 2. Flat response with explicit CANCELLED preserves CANCELLED
  storedPayment = null;
  const flatCancelRedirect = await handlePaymentFailureOrCancel(
    { tran_id: "KH-FLAT-1" },
    "CANCELLED",
    {
      findOrderByTranId: async () => ({ ...baseOrder }),
      queryGatewayByTranId: async () => ({
        APIConnect: "DONE",
        status: "CANCELLED",
        tran_id: "KH-FLAT-1",
        amount: "710.00",
        currency: "BDT",
        currency_type: "",
      }),
      markOrderFailed: async () => ({ ...baseOrder, status: "failed" }),
      upsertNonValidPayment: async (_tId, doc) => {
        storedPayment = doc;
        return doc;
      },
    }
  );
  assert.equal(storedPayment.status, "CANCELLED");
  assert.ok(flatCancelRedirect.includes("/payment/cancel"));

  // 3 & 4. Missing currency, USD, mismatched tran_id, and mismatched amount -> reject without DB mutation
  for (const badGateway of [
    { status: "FAILED", tran_id: "KH-FLAT-1", amount: "710.00", currency: "", currency_type: "" },
    { status: "FAILED", tran_id: "KH-FLAT-1", amount: "710.00", currency: "USD", currency_type: "" },
    { status: "FAILED", tran_id: "KH-OTHER", amount: "710.00", currency: "BDT", currency_type: "" },
    { status: "FAILED", tran_id: "KH-FLAT-1", amount: "999.00", currency: "BDT", currency_type: "" },
  ]) {
    let mutated = false;
    await handlePaymentFailureOrCancel({ tran_id: "KH-FLAT-1" }, "FAILED", {
      findOrderByTranId: async () => ({ ...baseOrder }),
      queryGatewayByTranId: async () => badGateway,
      markOrderFailed: async () => {
        mutated = true;
        return null;
      },
      upsertNonValidPayment: async () => {
        mutated = true;
        return null;
      },
    });
    assert.equal(mutated, false);
  }

  // 5. Flat VALID / VALIDATED -> never marks failed or overwrites valid payment, redirects to /payment/success
  for (const validStatus of ["VALID", "VALIDATED"]) {
    let mutated = false;
    const redirectUrl = await handlePaymentFailureOrCancel({ tran_id: "KH-FLAT-1" }, "FAILED", {
      findOrderByTranId: async () => ({ ...baseOrder }),
      queryGatewayByTranId: async () => ({
        status: validStatus,
        tran_id: "KH-FLAT-1",
        amount: "710.00",
        currency: "BDT",
        currency_type: "",
      }),
      markOrderFailed: async () => {
        mutated = true;
        return null;
      },
      upsertNonValidPayment: async () => {
        mutated = true;
        return null;
      },
    });
    assert.equal(mutated, false);
    assert.ok(redirectUrl.includes("/payment/success"));
  }

  // 6. Existing element array response compatibility
  let elementStored = null;
  await handlePaymentFailureOrCancel({ tran_id: "KH-FLAT-1" }, "FAILED", {
    findOrderByTranId: async () => ({ ...baseOrder }),
    queryGatewayByTranId: async () => ({
      element: [{ status: "FAILED", tran_id: "KH-FLAT-1", amount: "710", currency_type: "BDT" }],
    }),
    markOrderFailed: async () => ({ ...baseOrder, status: "failed" }),
    upsertNonValidPayment: async (_tId, doc) => {
      elementStored = doc;
      return doc;
    },
  });
  assert.equal(elementStored.status, "FAILED");

  // 7. Duplicate failure callback idempotency (already failed order returns null from conditional markOrderFailed)
  let upsertedAgain = false;
  const dupRedirect = await handlePaymentFailureOrCancel({ tran_id: "KH-FLAT-1" }, "FAILED", {
    findOrderByTranId: async () => ({ ...baseOrder, status: "failed" }),
    queryGatewayByTranId: async () => ({
      status: "FAILED",
      tran_id: "KH-FLAT-1",
      amount: "710.00",
      currency: "BDT",
      currency_type: "",
    }),
    markOrderFailed: async () => null,
    upsertNonValidPayment: async () => {
      upsertedAgain = true;
      return null;
    },
  });
  assert.equal(upsertedAgain, false);
  assert.ok(dupRedirect.includes("/payment/fail"));
});
