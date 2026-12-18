import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { createPreOrder, calculateOrderTotal } from "../src/modules/order/order.service.js";
import {
  handlePaymentFailureOrCancel,
  handlePaymentSuccess,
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
  assert.ok(failAfterSuccess.includes("/payment/fail"));
  assert.equal(upsertCalledAfterPaid, false);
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
