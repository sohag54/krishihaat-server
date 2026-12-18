import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { connectDB } from "../src/config/db.js";
import User from "../src/modules/user/user.model.js";
import Payment from "../src/modules/payment/payment.model.js";

const hasLiveMongo = Boolean(process.env.MONGODB_URI?.trim());

test(
  "[LIVE MONGODB] Shared users collection BetterAuth/Mongoose ObjectId compatibility & unique indexes",
  { skip: !hasLiveMongo },
  async () => {
    await connectDB();
    const testEmail = `audit-${Date.now()}@example.com`;
    const testTranId = `AUDIT-TXN-${Date.now()}`;

    try {
      // Simulate BetterAuth writing directly to the shared 'users' collection
      const rawInsert = await mongoose.connection.db.collection("users").insertOne({
        name: "Audit Operator",
        email: testEmail,
        emailVerified: false,
        role: "operator",
        farmName: "Audit Farm",
        isVerified: false,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      // Verify Mongoose User model reads the exact same document and ObjectId
      const mongooseUser = await User.findOne({ email: testEmail }).lean();
      assert.ok(mongooseUser);
      assert.equal(String(mongooseUser._id), String(rawInsert.insertedId));
      assert.equal(mongooseUser.role, "operator");
      assert.equal(mongooseUser.isVerified, false);

      // Verify unique index enforcement on payments.tranId without dropping unrelated indexes
      await Payment.createIndexes();
      const paymentIndexes = await Payment.collection.indexes();
      assert.ok(
        paymentIndexes.some((idx) => idx.key?.tranId === 1 && idx.unique === true),
        "payments.tranId unique index must exist"
      );
      const basePayment = {
        orderId: new mongoose.Types.ObjectId(),
        batchId: new mongoose.Types.ObjectId(),
        tranId: testTranId,
        amount: 500,
        currency: "BDT",
        status: "VALID",
        buyerEmail: testEmail,
        operatorEmail: testEmail,
        cropName: "Mango",
      };
      await Payment.create(basePayment);
      await assert.rejects(async () => {
        await Payment.create(basePayment);
      }, (err) => err?.code === 11000);
    } finally {
      await mongoose.connection.db.collection("users").deleteOne({ email: testEmail });
      await Payment.deleteOne({ tranId: testTranId });
      await mongoose.disconnect();
    }
  }
);
