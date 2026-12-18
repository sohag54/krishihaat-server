import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import {
  createBatch,
  deleteOperatorBatch,
  getOperatorStats,
  transitionBatchStatus,
  updateOperatorBatch,
} from "../src/modules/batch/batch.service.js";
import { getAdminStats, setOperatorVerification } from "../src/modules/admin/admin.service.js";
import { updateMyProfile } from "../src/modules/user/user.service.js";
import { handlePaymentSuccess } from "../src/modules/payment/payment.service.js";

test("[MOCKED DB] createBatch enforces active crop, future harvestDate, positive numbers, and operator fields", async () => {
  const cropId = new mongoose.Types.ObjectId();
  const opUser = { name: "Op One", email: "op@example.com", farmName: "Barind Farm" };

  // Rejects inactive crop
  await assert.rejects(
    () =>
      createBatch(
        {
          cropId: String(cropId),
          title: "Mango Batch",
          description: "Fresh",
          image: "https://example.com/a.jpg",
          district: "Rajshahi",
          harvestDate: new Date(Date.now() + 86400000).toISOString(),
          totalKg: 100,
          pricePerKg: 120,
          minOrderKg: 5,
          deliveryCharge: 80,
        },
        opUser,
        { findCropById: async () => ({ _id: cropId, name: "Mango", category: "Fruit", isActive: false }) }
      ),
    (err) => err.statusCode === 400 && err.code === "INACTIVE_CROP"
  );

  // Rejects past harvestDate
  await assert.rejects(
    () =>
      createBatch(
        {
          cropId: String(cropId),
          title: "Mango Batch",
          description: "Fresh",
          image: "https://example.com/a.jpg",
          district: "Rajshahi",
          harvestDate: new Date(Date.now() - 86400000).toISOString(),
          totalKg: 100,
          pricePerKg: 120,
          minOrderKg: 5,
          deliveryCharge: 80,
        },
        opUser
      ),
    (err) => err.statusCode === 400 && err.code === "VALIDATION_ERROR"
  );

  // Creates open batch with availableKg === totalKg
  const created = await createBatch(
    {
      cropId: String(cropId),
      title: "Mango Batch",
      description: "Fresh",
      image: "https://example.com/a.jpg",
      district: "Rajshahi",
      harvestDate: new Date(Date.now() + 86400000).toISOString(),
      totalKg: 100,
      pricePerKg: 120,
      minOrderKg: 5,
      deliveryCharge: 80,
    },
    opUser,
    {
      findCropById: async () => ({ _id: cropId, name: "Mango", category: "Fruit", isActive: true }),
      createBatchRecord: async (doc) => doc,
    }
  );
  assert.equal(created.status, "open");
  assert.equal(created.availableKg, 100);
  assert.equal(created.operatorEmail, "op@example.com");
});

test("[MOCKED DB] updateOperatorBatch enforces ownership, open status, and totalKg >= soldKg", async () => {
  const batchId = new mongoose.Types.ObjectId().toString();
  const baseBatch = {
    _id: batchId,
    operatorEmail: "op@example.com",
    status: "open",
    totalKg: 100,
    availableKg: 60, // 40 kg sold
    pricePerKg: 120,
    minOrderKg: 5,
    deliveryCharge: 80,
  };

  // Ownership check
  await assert.rejects(
    () => updateOperatorBatch(batchId, { totalKg: 120 }, "other@example.com", { findBatch: async () => baseBatch }),
    (err) => err.statusCode === 403 && err.code === "FORBIDDEN"
  );

  // totalKg < soldKg (40) rejected
  await assert.rejects(
    () => updateOperatorBatch(batchId, { totalKg: 30 }, "op@example.com", { findBatch: async () => baseBatch }),
    (err) => err.statusCode === 400 && err.code === "TOTAL_BELOW_SOLD"
  );

  // Valid increase recalculates via atomic $inc delta (+50) rather than stale $set
  let capturedFilter = null;
  let capturedUpdateOp = null;
  await updateOperatorBatch(batchId, { totalKg: 150 }, "op@example.com", {
    findBatch: async () => baseBatch,
    atomicUpdateBatch: async (filter, updateOp) => {
      capturedFilter = filter;
      capturedUpdateOp = updateOp;
      return { ...baseBatch, totalKg: 150, availableKg: 110 };
    },
  });
  assert.equal(capturedFilter.status, "open");
  assert.deepEqual(capturedUpdateOp.$inc, { totalKg: 50, availableKg: 50 });

  // Concurrent stock reduction conflict on negative delta returns 409 CONFLICT
  await assert.rejects(
    () =>
      updateOperatorBatch(batchId, { totalKg: 80 }, "op@example.com", {
        findBatch: async () => baseBatch,
        atomicUpdateBatch: async () => null,
      }),
    (err) => err.statusCode === 409 && err.code === "CONFLICT"
  );

  // Rejects javascript: XSS URL in image
  await assert.rejects(
    () =>
      updateOperatorBatch(batchId, { image: "javascript:alert(1)" }, "op@example.com", {
        findBatch: async () => baseBatch,
      }),
    (err) => err.statusCode === 400 && err.code === "VALIDATION_ERROR"
  );
});

test("[MOCKED DB] deleteOperatorBatch blocks deletion when confirmed orders exist or batch is not open", async () => {
  const batchId = new mongoose.Types.ObjectId().toString();
  await assert.rejects(
    () =>
      deleteOperatorBatch(batchId, "op@example.com", {
        findBatch: async () => ({ _id: batchId, operatorEmail: "op@example.com", status: "dispatched" }),
      }),
    (err) => err.statusCode === 400 && err.code === "BATCH_NOT_OPEN"
  );

  let batchExists = true;
  const runInMockTx = async (fn) => {
    const snapshot = batchExists;
    try {
      return await fn({});
    } catch (err) {
      batchExists = snapshot; // rollback on abort
      throw err;
    }
  };

  await assert.rejects(
    () =>
      deleteOperatorBatch(batchId, "op@example.com", {
        findBatch: async () => ({ _id: batchId, operatorEmail: "op@example.com", status: "open" }),
        runInTransaction: runInMockTx,
        txOps: {
          deleteOpenBatch: async () => {
            batchExists = false;
            return { _id: batchId, status: "open" };
          },
          hasConfirmedOrders: async () => ({ _id: "order-1" }),
        },
      }),
    (err) => err.statusCode === 400 && err.code === "BATCH_HAS_ORDERS"
  );
  assert.equal(batchExists, true, "Transaction abort must roll back batch deletion");
});

test("[MOCKED TRANSACTION] deleteOperatorBatch vs concurrent handlePaymentSuccess prevents orphaned confirmed orders", async () => {
  const batchId = new mongoose.Types.ObjectId().toString();
  const orderId = new mongoose.Types.ObjectId().toString();
  const tranId = "KH-RACE-DELETE-1";

  // Scenario A: deleteOperatorBatch commits first; concurrent payment sees missing batch -> cancelled/refund_pending
  let batchDoc = { _id: batchId, operatorEmail: "op@example.com", status: "open", availableKg: 20 };
  let orderDoc = { _id: orderId, batchId, tranId, quantityKg: 5, totalAmount: 500, status: "pending", paymentStatus: "unpaid" };
  let paymentDoc = null;

  const deleted = await deleteOperatorBatch(batchId, "op@example.com", {
    findBatch: async () => batchDoc,
    runInTransaction: async (fn) => fn({}),
    txOps: {
      deleteOpenBatch: async () => {
        if (!batchDoc || batchDoc.status !== "open") return null;
        const copy = { ...batchDoc };
        batchDoc = null;
        return copy;
      },
      hasConfirmedOrders: async () =>
        orderDoc.status === "confirmed" ? { _id: orderDoc._id } : null,
    },
  });
  assert.equal(deleted._id, batchId);
  assert.equal(batchDoc, null);

  const redirectUrl = await handlePaymentSuccess(
    { tran_id: tranId, val_id: "VAL-1" },
    {
      findOrderByTranId: async () => orderDoc,
      validateTransaction: async () => ({
        status: "VALID",
        tran_id: tranId,
        currency: "BDT",
        amount: "500",
      }),
      runInTransaction: async (fn) => fn({}),
      txOps: {
        readOrder: async () => orderDoc,
        readPayment: async () => paymentDoc,
        decrementStock: async () => null, // batch was deleted
        transitionOrder: async (_id, _tId, nextStatus, nextPaymentStatus) => {
          orderDoc = { ...orderDoc, status: nextStatus, paymentStatus: nextPaymentStatus };
          return orderDoc;
        },
        upsertValidPayment: async (_tId, doc) => {
          paymentDoc = { ...doc };
          return paymentDoc;
        },
      },
    }
  );
  assert.ok(redirectUrl.includes("/payment/success"));
  assert.equal(orderDoc.status, "cancelled");
  assert.equal(orderDoc.paymentStatus, "refund_pending");

  // Scenario B: payment commits first -> deleteOperatorBatch sees confirmed order and rolls back
  let batch2 = { _id: batchId, operatorEmail: "op@example.com", status: "open", availableKg: 20 };
  const order2 = { _id: orderId, batchId, status: "confirmed", paymentStatus: "paid" };

  await assert.rejects(
    () =>
      deleteOperatorBatch(batchId, "op@example.com", {
        findBatch: async () => batch2,
        runInTransaction: async (fn) => {
          const snapshot = { ...batch2 };
          try {
            return await fn({});
          } catch (err) {
            batch2 = snapshot;
            throw err;
          }
        },
        txOps: {
          deleteOpenBatch: async () => {
            const copy = { ...batch2 };
            batch2 = null;
            return copy;
          },
          hasConfirmedOrders: async () => (order2.status === "confirmed" ? { _id: order2._id } : null),
        },
      }),
    (err) => err.statusCode === 400 && err.code === "BATCH_HAS_ORDERS"
  );
  assert.ok(batch2, "Batch must remain intact after rollback");
});

test("[MOCKED DB] deleteOperatorBatch handles concurrent status transition and transaction failure rollback", async () => {
  const batchId = new mongoose.Types.ObjectId().toString();

  // Concurrent status transition (open -> dispatched) before deleteOpenBatch runs inside tx -> 409 CONFLICT
  await assert.rejects(
    () =>
      deleteOperatorBatch(batchId, "op@example.com", {
        findBatch: async () => ({ _id: batchId, operatorEmail: "op@example.com", status: "open" }),
        runInTransaction: async (fn) => fn({}),
        txOps: {
          deleteOpenBatch: async () => null,
          hasConfirmedOrders: async () => null,
        },
      }),
    (err) => err.statusCode === 409 && err.code === "CONFLICT"
  );

  // Unexpected DB error during hasConfirmedOrders rolls back deleteOpenBatch
  let batchPersisted = true;
  await assert.rejects(
    () =>
      deleteOperatorBatch(batchId, "op@example.com", {
        findBatch: async () => ({ _id: batchId, operatorEmail: "op@example.com", status: "open" }),
        runInTransaction: async (fn) => {
          const snapshot = batchPersisted;
          try {
            return await fn({});
          } catch (err) {
            batchPersisted = snapshot;
            throw err;
          }
        },
        txOps: {
          deleteOpenBatch: async () => {
            batchPersisted = false;
            return { _id: batchId };
          },
          hasConfirmedOrders: async () => {
            throw new Error("Simulated transient DB failure");
          },
        },
      }),
    /Simulated transient DB failure/
  );
  assert.equal(batchPersisted, true, "Failed transaction must leave batch intact");
});

test("[MOCKED DB] transitionBatchStatus enforces Batch Status Rules and cascades to orders", async () => {
  const batchId = new mongoose.Types.ObjectId().toString();

  // Invalid transition: delivered -> open
  await assert.rejects(
    () =>
      transitionBatchStatus(batchId, "open", "op@example.com", {
        findBatch: async () => ({ _id: batchId, operatorEmail: "op@example.com", status: "delivered" }),
      }),
    (err) => err.statusCode === 400 && err.code === "INVALID_STATUS_TRANSITION"
  );

  // Valid: open -> cancelled cascades confirmed orders to cancelled + refund_pending
  let cascadedFilter = null;
  let cascadedUpdate = null;
  await transitionBatchStatus(batchId, "cancelled", "op@example.com", {
    findBatch: async () => ({ _id: batchId, operatorEmail: "op@example.com", status: "open" }),
    runInTransaction: async (fn) => fn({}),
    txOps: {
      updateBatch: async () => ({ _id: batchId, status: "cancelled" }),
      cascadeOrders: async (filter, update) => {
        cascadedFilter = filter;
        cascadedUpdate = update;
      },
    },
  });
  assert.deepEqual(cascadedFilter, { batchId, status: "confirmed" });
  assert.deepEqual(cascadedUpdate, { status: "cancelled", paymentStatus: "refund_pending" });
});

test("[MOCKED DB] getOperatorStats & getAdminStats return aggregation pipeline results", async () => {
  const opStats = await getOperatorStats("op@example.com", {
    aggregateBatches: async () => [{ totalBatches: 4, openBatches: 2 }],
    aggregateOrders: async () => [{ totalKgSold: 120 }],
    aggregatePayments: async () => [{ totalRevenue: 14400 }],
  });
  assert.deepEqual(opStats, {
    totalBatches: 4,
    openBatches: 2,
    totalKgSold: 120,
    totalRevenue: 14400,
  });

  const adminStats = await getAdminStats({
    aggregateUsers: async () => [{ totalUsers: 10, totalOperators: 3, pendingOperators: 1 }],
    aggregateBatches: async () => [{ totalBatches: 8 }],
    aggregatePayments: async (pipeline) => {
      const isChart = pipeline.some((s) => s.$limit);
      return isChart
        ? [{ _id: "Himsagar Mango", revenue: 5000, transactions: 4 }]
        : [{ totalRevenue: 5000 }];
    },
  });
  assert.equal(adminStats.totalUsers, 10);
  assert.equal(adminStats.pendingOperators, 1);
  assert.equal(adminStats.chartData[0].name, "Himsagar Mango");
});

test("[MOCKED DB] setOperatorVerification & updateMyProfile enforce role and field protections", async () => {
  const userId = new mongoose.Types.ObjectId().toString();
  await assert.rejects(
    () =>
      setOperatorVerification(userId, true, {
        findById: async () => ({ _id: userId, role: "user" }),
      }),
    (err) => err.statusCode === 400 && err.code === "INVALID_TARGET_ROLE"
  );

  // updateMyProfile ignores email and role even if sent in payload
  const saved = await updateMyProfile(
    { _id: userId, role: "user", email: "real@example.com" },
    { name: "New Name", email: "hacked@example.com", role: "admin" },
    { updateById: async (_id, update) => update }
  );
  assert.equal(saved.name, "New Name");
  assert.equal("email" in saved, false);
  assert.equal("role" in saved, false);

  // Rejects javascript: XSS URL in profile image
  await assert.rejects(
    () =>
      updateMyProfile(
        { _id: userId, role: "user", email: "real@example.com" },
        { image: "javascript:alert(1)" }
      ),
    (err) => err.statusCode === 400 && err.code === "VALIDATION_ERROR"
  );
});
