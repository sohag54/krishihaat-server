import test from "node:test";
import assert from "node:assert/strict";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";

import { connectDB } from "../src/config/db.js";
import User from "../src/modules/user/user.model.js";
import Crop from "../src/modules/crop/crop.model.js";
import Batch from "../src/modules/batch/batch.model.js";
import Order from "../src/modules/order/order.model.js";
import Payment from "../src/modules/payment/payment.model.js";
import {
  JWT_AUDIENCE,
  JWT_ISSUER,
  createRoleMiddleware,
  verifyToken,
} from "../src/middlewares/auth.middleware.js";

const TEST_SECRET = "test-only-phase1-jwt-secret-32-chars-min";
process.env.JWT_SECRET = TEST_SECRET;

function createMockRes() {
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
  return res;
}

test("5 core Mongoose models use exact collection names and unique/compound indexes", () => {
  assert.equal(User.collection.collectionName, "users");
  assert.equal(Crop.collection.collectionName, "crops");
  assert.equal(Batch.collection.collectionName, "batches");
  assert.equal(Order.collection.collectionName, "orders");
  assert.equal(Payment.collection.collectionName, "payments");

  const paymentIndexes = Payment.schema.indexes();
  assert.ok(
    paymentIndexes.some(([fields, opts]) => fields.tranId === 1 && opts.unique === true),
    "payments.tranId must have a unique index"
  );

  const orderIndexes = Order.schema.indexes();
  assert.ok(
    orderIndexes.some(([fields]) => fields.operatorEmail === 1 && fields.status === 1),
    "orders must have { operatorEmail: 1, status: 1 } index"
  );
  assert.ok(
    orderIndexes.some(([fields, opts]) => fields.tranId === 1 && opts.unique === true),
    "orders.tranId must have a unique index"
  );
});

test("Model validations enforce schema rules and defaults", () => {
  const user = new User({ name: "Buyer One", email: "BUYER@Example.com" });
  assert.equal(user.role, "user");
  assert.equal(user.isVerified, false);
  assert.equal(user.email, "buyer@example.com");
  assert.equal(user.validateSync(), undefined);

  const badRoleUser = new User({ name: "Bad", email: "bad@example.com", role: "superadmin" });
  assert.ok(badRoleUser.validateSync()?.errors?.role);

  const badBatch = new Batch({
    cropId: new mongoose.Types.ObjectId(),
    cropName: "Mango",
    category: "Fruit",
    title: "Test",
    description: "Test",
    image: "https://example.com/a.jpg",
    district: "Rajshahi",
    harvestDate: new Date(Date.now() + 86400000),
    totalKg: 0,
    availableKg: 0,
    pricePerKg: 100,
    minOrderKg: 1.5,
    deliveryCharge: 50,
    operatorName: "Op",
    operatorEmail: "op@example.com",
    farmName: "Farm",
  });
  const batchErr = badBatch.validateSync();
  assert.ok(batchErr?.errors?.totalKg);
  assert.ok(batchErr?.errors?.minOrderKg);

  const badOrder = new Order({
    batchId: new mongoose.Types.ObjectId(),
    batchTitle: "Test",
    cropName: "Mango",
    image: "https://example.com/a.jpg",
    harvestDate: new Date(),
    operatorEmail: "op@example.com",
    farmName: "Farm",
    buyerName: "Buyer",
    buyerEmail: "buyer@example.com",
    buyerPhone: "01700000000",
    deliveryAddress: "Dhaka",
    deliveryDistrict: "Dhaka",
    quantityKg: 2.5,
    pricePerKg: 100,
    deliveryCharge: 50,
    totalAmount: 300,
    tranId: "TXN-1",
    review: { rating: 6 },
  });
  const orderErr = badOrder.validateSync();
  assert.ok(orderErr?.errors?.quantityKg);
  assert.ok(orderErr?.errors?.["review.rating"]);

  const badPayment = new Payment({
    orderId: new mongoose.Types.ObjectId(),
    batchId: new mongoose.Types.ObjectId(),
    tranId: "TXN-1",
    amount: 300,
    currency: "USD",
    status: "VALID",
    buyerEmail: "buyer@example.com",
    operatorEmail: "op@example.com",
    cropName: "Mango",
  });
  assert.ok(badPayment.validateSync()?.errors?.currency);
});

test("verifyToken rejects missing, expired, tampered, wrong-iss, wrong-aud, and wrong-alg JWTs", () => {
  const missingReq = { headers: {} };
  const missingRes = createMockRes();
  verifyToken(missingReq, missingRes, () => {
    throw new Error("should not call next");
  });
  assert.equal(missingRes.statusCode, 401);

  const expiredToken = jwt.sign(
    { email: "u@example.com" },
    TEST_SECRET,
    { algorithm: "HS256", issuer: JWT_ISSUER, audience: JWT_AUDIENCE, subject: "123", expiresIn: "-1s" }
  );
  const expRes = createMockRes();
  verifyToken({ headers: { authorization: `Bearer ${expiredToken}` } }, expRes, () => {});
  assert.equal(expRes.statusCode, 401);
  assert.equal(expRes.body.code, "TOKEN_EXPIRED");

  const tamperedToken = jwt.sign(
    { email: "u@example.com" },
    "wrong-secret",
    { algorithm: "HS256", issuer: JWT_ISSUER, audience: JWT_AUDIENCE, subject: "123", expiresIn: "15m" }
  );
  const tampRes = createMockRes();
  verifyToken({ headers: { authorization: `Bearer ${tamperedToken}` } }, tampRes, () => {});
  assert.equal(tampRes.statusCode, 401);

  const wrongIssToken = jwt.sign(
    { email: "u@example.com" },
    TEST_SECRET,
    { algorithm: "HS256", issuer: "other-app", audience: JWT_AUDIENCE, subject: "123", expiresIn: "15m" }
  );
  const issRes = createMockRes();
  verifyToken({ headers: { authorization: `Bearer ${wrongIssToken}` } }, issRes, () => {});
  assert.equal(issRes.statusCode, 401);

  const wrongAudToken = jwt.sign(
    { email: "u@example.com" },
    TEST_SECRET,
    { algorithm: "HS256", issuer: JWT_ISSUER, audience: "other-api", subject: "123", expiresIn: "15m" }
  );
  const audRes = createMockRes();
  verifyToken({ headers: { authorization: `Bearer ${wrongAudToken}` } }, audRes, () => {});
  assert.equal(audRes.statusCode, 401);

  const wrongAlgToken = jwt.sign(
    { email: "u@example.com" },
    TEST_SECRET,
    { algorithm: "HS512", issuer: JWT_ISSUER, audience: JWT_AUDIENCE, subject: "123", expiresIn: "15m" }
  );
  const algRes = createMockRes();
  verifyToken({ headers: { authorization: `Bearer ${wrongAlgToken}` } }, algRes, () => {});
  assert.equal(algRes.statusCode, 401);
});

test("verifyToken accepts valid JWT and role middlewares enforce authoritative DB role & isVerified", async () => {
  const validToken = jwt.sign(
    { email: "Buyer@Example.com", role: "admin" }, // Forged role claim must be ignored
    TEST_SECRET,
    { algorithm: "HS256", issuer: JWT_ISSUER, audience: JWT_AUDIENCE, subject: "65f000000000000000000001", expiresIn: "15m" }
  );

  const req = { headers: { authorization: `Bearer ${validToken}` } };
  const res = createMockRes();
  let nextCalled = false;
  verifyToken(req, res, () => {
    nextCalled = true;
  });

  assert.equal(nextCalled, true);
  assert.deepEqual(req.user, {
    sub: "65f000000000000000000001",
    email: "buyer@example.com",
  });

  // Authoritative DB lookup by _id returns role='user', ignoring forged JWT claim 'admin'
  const mockFindUserById = async (id) => ({
    _id: id,
    email: "buyer@example.com",
    role: "user",
    isVerified: false,
  });
  const adminGuard = createRoleMiddleware({ allowedRoles: ["admin"] }, mockFindUserById);
  const adminRes = createMockRes();
  await adminGuard(req, adminRes, () => {
    throw new Error("should not allow user as admin");
  });
  assert.equal(adminRes.statusCode, 403);

  // Verified operator check blocks unverified operator and allows verified operator
  const unverifiedOpGuard = createRoleMiddleware(
    { allowedRoles: ["operator"], requireVerifiedOperator: true },
    async (id) => ({ _id: id, email: "op@example.com", role: "operator", isVerified: false })
  );
  const opRes = createMockRes();
  await unverifiedOpGuard(
    { user: { sub: "65f000000000000000000002", email: "op@example.com" } },
    opRes,
    () => {}
  );
  assert.equal(opRes.statusCode, 403);
  assert.equal(opRes.body.code, "OPERATOR_NOT_VERIFIED");

  const verifiedOpGuard = createRoleMiddleware(
    { allowedRoles: ["operator"], requireVerifiedOperator: true },
    async (id) => ({ _id: id, email: "op@example.com", role: "operator", isVerified: true })
  );
  let opNext = false;
  await verifiedOpGuard(
    { user: { sub: "65f000000000000000000002", email: "op@example.com" } },
    createMockRes(),
    () => {
      opNext = true;
    }
  );
  assert.equal(opNext, true);
});

test("[MOCKED DB] JWT identity binding to _id + email rejects invalid sub, deleted user, email mismatch, and reassignment", async () => {
  // 1. Invalid sub (non-ObjectId) rejected by verifyToken with 401 INVALID_SUBJECT
  const badSubToken = jwt.sign(
    { email: "buyer@example.com" },
    TEST_SECRET,
    { algorithm: "HS256", issuer: JWT_ISSUER, audience: JWT_AUDIENCE, subject: "not-an-objectid", expiresIn: "15m" }
  );
  const badSubRes = createMockRes();
  verifyToken({ headers: { authorization: `Bearer ${badSubToken}` } }, badSubRes, () => {
    throw new Error("should not accept non-ObjectId sub");
  });
  assert.equal(badSubRes.statusCode, 401);
  assert.equal(badSubRes.body.code, "INVALID_SUBJECT");

  // 2. Deleted user (findUserById returns null) -> 403 FORBIDDEN
  const deletedGuard = createRoleMiddleware({ allowedRoles: ["user"] }, async () => null);
  const deletedRes = createMockRes();
  await deletedGuard(
    { user: { sub: "65f000000000000000000003", email: "deleted@example.com" } },
    deletedRes,
    () => {}
  );
  assert.equal(deletedRes.statusCode, 403);
  assert.equal(deletedRes.body.code, "FORBIDDEN");

  // 3. Valid sub + mismatching email (or email reassigned to another account) -> 403 IDENTITY_MISMATCH
  const mismatchGuard = createRoleMiddleware(
    { allowedRoles: ["user"] },
    async (id) => ({
      _id: id,
      email: "reassigned@example.com",
      role: "user",
      isVerified: false,
    })
  );
  const mismatchRes = createMockRes();
  await mismatchGuard(
    { user: { sub: "65f000000000000000000004", email: "original@example.com" } },
    mismatchRes,
    () => {
      throw new Error("should not allow email mismatch");
    }
  );
  assert.equal(mismatchRes.statusCode, 403);
  assert.equal(mismatchRes.body.code, "IDENTITY_MISMATCH");
});

test("[MOCKED DB] Role changes in MongoDB after JWT issuance take effect immediately", async () => {
  const token = jwt.sign(
    { email: "dynamic@example.com" },
    TEST_SECRET,
    { algorithm: "HS256", issuer: JWT_ISSUER, audience: JWT_AUDIENCE, subject: "65f000000000000000000099", expiresIn: "15m" }
  );

  const req = { headers: { authorization: `Bearer ${token}` } };
  verifyToken(req, createMockRes(), () => {});

  // Initially DB says 'admin'
  let dbRole = "admin";
  const adminGuard = createRoleMiddleware(
    { allowedRoles: ["admin"] },
    async (id) => ({ _id: id, email: "dynamic@example.com", role: dbRole, isVerified: false })
  );

  let allowed = false;
  await adminGuard(req, createMockRes(), () => {
    allowed = true;
  });
  assert.equal(allowed, true);

  // Admin is demoted in MongoDB while the same 15m JWT is still valid
  dbRole = "user";
  const demotedRes = createMockRes();
  await adminGuard(req, demotedRes, () => {
    throw new Error("demoted user must not pass adminGuard");
  });
  assert.equal(demotedRes.statusCode, 403);
});

test("Missing JWT_SECRET fails securely with 500 SERVER_MISCONFIGURED", () => {
  const prevSecret = process.env.JWT_SECRET;
  delete process.env.JWT_SECRET;

  try {
    const res = createMockRes();
    verifyToken(
      { headers: { authorization: "Bearer some.jwt.token" } },
      res,
      () => {
        throw new Error("should not call next");
      }
    );
    assert.equal(res.statusCode, 500);
    assert.equal(res.body.code, "SERVER_MISCONFIGURED");
  } finally {
    process.env.JWT_SECRET = prevSecret;
  }
});

test("Database connection failure behavior in development and production", async () => {
  const prevUri = process.env.MONGODB_URI;
  const prevEnv = process.env.NODE_ENV;
  delete process.env.MONGODB_URI;

  try {
    process.env.NODE_ENV = "development";
    const devResult = await connectDB();
    assert.deepEqual(devResult, { connected: false, state: "disconnected" });

    process.env.NODE_ENV = "production";
    await assert.rejects(async () => {
      await connectDB();
    }, /MONGODB_URI is not set/);
  } finally {
    if (prevUri !== undefined) process.env.MONGODB_URI = prevUri;
    process.env.NODE_ENV = prevEnv;
  }
});
