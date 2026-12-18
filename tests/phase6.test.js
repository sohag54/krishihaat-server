import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { buildSeedDataset, seedDatabase } from "../src/seed.js";
import User from "../src/modules/user/user.model.js";
import Crop from "../src/modules/crop/crop.model.js";
import Batch from "../src/modules/batch/batch.model.js";
import Order from "../src/modules/order/order.model.js";
import Payment from "../src/modules/payment/payment.model.js";

function createInMemoryModel(MongooseModel, matchFn) {
  const store = [];
  return {
    store,
    findOne(query) {
      const found = store.find((doc) => matchFn(doc, query)) || null;
      return {
        lean: async () => (found ? { ...found } : null),
      };
    },
    async create(payload) {
      const instance = new MongooseModel(payload);
      await instance.validate();
      const plain = instance.toObject();
      store.push(plain);
      return {
        toObject: () => ({ ...plain }),
      };
    },
  };
}

test("buildSeedDataset covers all 11 required Phase 6 seed scenarios with consistent stock and reviews", () => {
  const ds = buildSeedDataset();

  assert.ok(ds.users.some((u) => u.role === "admin" && u.isVerified === true));
  assert.equal(ds.users.filter((u) => u.role === "operator" && u.isVerified).length, 2);
  assert.equal(ds.users.filter((u) => u.role === "operator" && !u.isVerified).length, 1);
  assert.ok(ds.users.filter((u) => u.role === "user").length >= 2);
  assert.ok(ds.crops.length >= 8 && ds.crops.every((c) => c.isActive));

  const openInStock = ds.batches.filter((b) => b.status === "open" && b.availableKg > 0);
  const openSoldOut = ds.batches.filter((b) => b.status === "open" && b.availableKg === 0);
  const dispatched = ds.batches.filter((b) => b.status === "dispatched");
  const delivered = ds.batches.filter((b) => b.status === "delivered");

  assert.ok(openInStock.length >= 6);
  assert.ok(openSoldOut.length >= 1);
  assert.ok(dispatched.length >= 1);
  assert.ok(delivered.length >= 1);

  for (const order of ds.orders) {
    assert.equal(order.paymentStatus, "paid");
    if (order.status !== "delivered") {
      assert.equal(order.review, null);
    } else {
      assert.ok(order.review && order.review.rating >= 1 && order.review.rating <= 5);
    }
  }

  // Verify inventory consistency: batch.totalKg - batch.availableKg === sum of confirmed/dispatched/delivered order quantities
  for (const batch of ds.batches) {
    const orderedKg = ds.orders
      .filter((o) => o.batchTitle === batch.title)
      .reduce((sum, o) => sum + o.quantityKg, 0);
    assert.equal(
      batch.totalKg - batch.availableKg,
      orderedKg,
      `Inventory mismatch for batch "${batch.title}"`
    );
  }
});

test("[MOCKED IN-MEMORY DB] seedDatabase validates Mongoose models, preserves existing users, and is idempotent across repeated runs", async () => {
  const usersModel = createInMemoryModel(User, (d, q) => d.email === q.email);
  const cropsModel = createInMemoryModel(Crop, (d, q) => d.name === q.name);
  const batchesModel = createInMemoryModel(
    Batch,
    (d, q) => d.operatorEmail === q.operatorEmail && d.title === q.title
  );
  const ordersModel = createInMemoryModel(Order, (d, q) => d.tranId === q.tranId);
  const paymentsModel = createInMemoryModel(Payment, (d, q) => d.tranId === q.tranId);

  // Pre-existing real customer account must never be overwritten
  const realCustomer = {
    _id: new mongoose.Types.ObjectId(),
    name: "Existing Real Customer",
    email: "real.customer@example.com",
    role: "user",
    isVerified: false,
  };
  usersModel.store.push(realCustomer);

  const accountDocs = [];
  const accountCollection = {
    findOne: async ({ userId, providerId }) =>
      accountDocs.find(
        (a) => String(a.userId) === String(userId) && a.providerId === providerId
      ) || null,
    insertOne: async (doc) => {
      accountDocs.push(doc);
    },
  };

  const models = {
    User: usersModel,
    Crop: cropsModel,
    Batch: batchesModel,
    Order: ordersModel,
    Payment: paymentsModel,
  };

  const firstRun = await seedDatabase({
    seedDefaultPassword: "DemoPassword123",
    models,
    accountCollection,
  });

  assert.equal(firstRun.usersCreated, 6);
  assert.equal(firstRun.accountsCreated, 6);
  assert.equal(firstRun.cropsCreated, 9);
  assert.equal(firstRun.batchesCreated, 11);
  assert.equal(firstRun.ordersCreated, 7);
  assert.equal(firstRun.paymentsCreated, 7);

  // Verify relationships and payment totals match orders
  for (const payment of paymentsModel.store) {
    const order = ordersModel.store.find((o) => o.tranId === payment.tranId);
    assert.ok(order);
    assert.equal(String(payment.orderId), String(order._id));
    assert.equal(String(payment.batchId), String(order.batchId));
    assert.equal(payment.amount, order.totalAmount);
    assert.equal(payment.status, "VALID");
    assert.equal(payment.currency, "BDT");
  }

  // Second run must create zero duplicates and leave real customer untouched
  const secondRun = await seedDatabase({
    seedDefaultPassword: "DemoPassword123",
    models,
    accountCollection,
  });

  assert.deepEqual(secondRun, {
    usersCreated: 0,
    accountsCreated: 0,
    cropsCreated: 0,
    batchesCreated: 0,
    ordersCreated: 0,
    paymentsCreated: 0,
  });
  assert.equal(usersModel.store.length, 7); // 1 real + 6 demo
  assert.equal(usersModel.store[0].name, "Existing Real Customer");
});
