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

  await assert.rejects(
    () =>
      deleteOperatorBatch(batchId, "op@example.com", {
        findBatch: async () => ({ _id: batchId, operatorEmail: "op@example.com", status: "open" }),
        hasConfirmedOrders: async () => ({ _id: "order-1" }),
      }),
    (err) => err.statusCode === 400 && err.code === "BATCH_HAS_ORDERS"
  );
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
