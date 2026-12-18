import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import {
  askHarvestAssistant,
  generateBatchDescription,
  generateGeminiText,
} from "../src/modules/ai/ai.service.js";
import { submitOrderReview } from "../src/modules/order/order.service.js";
import { createRateLimiter } from "../src/middlewares/rateLimit.middleware.js";
import { createRoleMiddleware } from "../src/middlewares/auth.middleware.js";
import aiRouter from "../src/modules/ai/ai.route.js";

test("generateGeminiText fails gracefully on missing API key, 429 quota, upstream 500, and empty output", async () => {
  await assert.rejects(
    () =>
      generateGeminiText({
        systemInstruction: "sys",
        contents: [{ role: "user", parts: [{ text: "hi" }] }],
        apiKey: "",
      }),
    (err) => err.statusCode === 503 && err.code === "AI_NOT_CONFIGURED"
  );

  await assert.rejects(
    () =>
      generateGeminiText({
        systemInstruction: "sys",
        contents: [{ role: "user", parts: [{ text: "hi" }] }],
        apiKey: "test-key",
        fetchImpl: async () => ({ ok: false, status: 429 }),
      }),
    (err) => err.statusCode === 429 && err.code === "AI_QUOTA_EXCEEDED"
  );

  await assert.rejects(
    () =>
      generateGeminiText({
        systemInstruction: "sys",
        contents: [{ role: "user", parts: [{ text: "hi" }] }],
        apiKey: "test-key",
        fetchImpl: async () => ({ ok: false, status: 500 }),
      }),
    (err) => err.statusCode === 503 && err.code === "AI_UPSTREAM_ERROR"
  );

  await assert.rejects(
    () =>
      generateGeminiText({
        systemInstruction: "sys",
        contents: [{ role: "user", parts: [{ text: "hi" }] }],
        apiKey: "test-key",
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          json: async () => ({ candidates: [{ content: { parts: [] } }] }),
        }),
      }),
    (err) => err.statusCode === 503 && err.code === "AI_EMPTY_RESPONSE"
  );
});

test("[MOCKED DB + MOCKED GEMINI] askHarvestAssistant grounds system prompt in live batches and crops", async () => {
  await assert.rejects(
    () => askHarvestAssistant({ message: "   " }),
    (err) => err.statusCode === 400 && err.code === "VALIDATION_ERROR"
  );

  let capturedSystem = "";
  let capturedContents = [];

  const result = await askHarvestAssistant(
    {
      message: "Which mango is cheapest?",
      history: [{ role: "user", text: "Hello" }, { role: "invalid", text: "skip" }],
    },
    {
      findOpenBatches: async () => [
        {
          title: "Rajshahi Himsagar Batch",
          cropName: "Himsagar Mango",
          category: "Fruit",
          district: "Rajshahi",
          pricePerKg: 130,
          deliveryCharge: 80,
          availableKg: 50,
          minOrderKg: 5,
          harvestDate: "2026-06-15T00:00:00.000Z",
          farmName: "Barind Agro",
        },
      ],
      findActiveCrops: async () => [{ name: "Himsagar Mango", category: "Fruit", season: "May-Jul" }],
      callGemini: async ({ systemInstruction, contents }) => {
        capturedSystem = systemInstruction;
        capturedContents = contents;
        return "Rajshahi Himsagar Batch is ৳130/kg with 50 kg available.";
      },
    }
  );

  assert.match(result.reply, /130\/kg/);
  assert.match(capturedSystem, /Rajshahi Himsagar Batch/);
  assert.match(capturedSystem, /Barind Agro/);
  assert.equal(capturedContents.length, 2);
});

test("[MOCKED GEMINI] generateBatchDescription validates inputs and returns generated copy", async () => {
  await assert.rejects(
    () => generateBatchDescription({ cropName: "Mango", district: "" }),
    (err) => err.statusCode === 400 && err.code === "VALIDATION_ERROR"
  );

  const res = await generateBatchDescription(
    { cropName: "Himsagar Mango", district: "Rajshahi", keywords: "tree-ripened, hand-sorted" },
    {
      callGemini: async () =>
        "Fresh tree-ripened Himsagar mangoes harvested directly from Rajshahi orchards and hand-sorted for safe home delivery.",
    }
  );
  assert.match(res.description, /Rajshahi/);
});

test("[MOCKED DB] submitOrderReview enforces rating bounds, ownership, delivered status, and single review", async () => {
  const orderId = new mongoose.Types.ObjectId().toString();

  // Rejects non-integer or out-of-range rating
  await assert.rejects(
    () => submitOrderReview(orderId, { rating: 6 }, "buyer@example.com"),
    (err) => err.statusCode === 400 && err.code === "VALIDATION_ERROR"
  );

  // Rejects non-owner (403)
  await assert.rejects(
    () =>
      submitOrderReview(orderId, { rating: 5 }, "other@example.com", {
        atomicSetReview: async () => null,
        findOrderById: async () => ({
          _id: orderId,
          buyerEmail: "buyer@example.com",
          status: "delivered",
          review: null,
        }),
      }),
    (err) => err.statusCode === 403 && err.code === "FORBIDDEN"
  );

  // Rejects non-delivered order (400)
  await assert.rejects(
    () =>
      submitOrderReview(orderId, { rating: 5 }, "buyer@example.com", {
        atomicSetReview: async () => null,
        findOrderById: async () => ({
          _id: orderId,
          buyerEmail: "buyer@example.com",
          status: "dispatched",
          review: null,
        }),
      }),
    (err) => err.statusCode === 400 && err.code === "ORDER_NOT_DELIVERED"
  );

  // Rejects duplicate review (400)
  await assert.rejects(
    () =>
      submitOrderReview(orderId, { rating: 4 }, "buyer@example.com", {
        atomicSetReview: async () => null,
        findOrderById: async () => ({
          _id: orderId,
          buyerEmail: "buyer@example.com",
          status: "delivered",
          review: { rating: 5 },
        }),
      }),
    (err) => err.statusCode === 400 && err.code === "ALREADY_REVIEWED"
  );

  // Saves valid review atomically
  const saved = await submitOrderReview(
    orderId,
    { rating: 5, comment: "  Very sweet and fresh!  " },
    "buyer@example.com",
    {
      atomicSetReview: async (_id, email, reviewDoc) => ({
        _id: orderId,
        buyerEmail: email,
        status: "delivered",
        review: reviewDoc,
      }),
    }
  );
  assert.equal(saved.review.rating, 5);
  assert.equal(saved.review.comment, "Very sweet and fresh!");
});

test("[MOCKED DB] Concurrent duplicate submitOrderReview submissions allow only one review", async () => {
  const orderId = new mongoose.Types.ObjectId().toString();
  let storedOrder = {
    _id: orderId,
    buyerEmail: "buyer@example.com",
    status: "delivered",
    review: null,
  };

  const atomicSetReview = async (_id, email, reviewDoc) => {
    if (
      storedOrder.buyerEmail !== email ||
      storedOrder.status !== "delivered" ||
      storedOrder.review !== null
    ) {
      return null;
    }
    storedOrder = { ...storedOrder, review: reviewDoc };
    return storedOrder;
  };
  const findOrderById = async () => storedOrder;

  const [r1, r2] = await Promise.allSettled([
    submitOrderReview(orderId, { rating: 5, comment: "First" }, "buyer@example.com", {
      atomicSetReview,
      findOrderById,
    }),
    submitOrderReview(orderId, { rating: 2, comment: "Second" }, "buyer@example.com", {
      atomicSetReview,
      findOrderById,
    }),
  ]);

  const fulfilled = [r1, r2].filter((r) => r.status === "fulfilled");
  const rejected = [r1, r2].filter((r) => r.status === "rejected");
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].reason.code, "ALREADY_REVIEWED");
  assert.equal(storedOrder.review.comment, "First");
});

test("createRateLimiter enforces per-user request limit, Retry-After header, and window reset", () => {
  let clock = 1000;
  const limiter = createRateLimiter({
    windowMs: 60000,
    maxRequests: 2,
    now: () => clock,
  });

  const makeRes = () => {
    const headers = {};
    let statusCode = 200;
    let body = null;
    return {
      headers,
      get statusCode() {
        return statusCode;
      },
      get body() {
        return body;
      },
      setHeader: (k, v) => {
        headers[k] = v;
      },
      status: (code) => {
        statusCode = code;
        return {
          json: (payload) => {
            body = payload;
          },
        };
      },
    };
  };

  let nextCalls = 0;
  const reqA = { dbUser: { _id: "user-a" } };
  const reqB = { dbUser: { _id: "user-b" } };

  limiter(reqA, makeRes(), () => {
    nextCalls += 1;
  });
  limiter(reqA, makeRes(), () => {
    nextCalls += 1;
  });
  assert.equal(nextCalls, 2);

  // 3rd request for user-a is blocked with 429
  const blockedRes = makeRes();
  limiter(reqA, blockedRes, () => {
    nextCalls += 1;
  });
  assert.equal(nextCalls, 2);
  assert.equal(blockedRes.statusCode, 429);
  assert.equal(blockedRes.body.code, "RATE_LIMIT_EXCEEDED");
  assert.ok(Number(blockedRes.headers["Retry-After"]) >= 1);

  // Different user-b is unaffected
  limiter(reqB, makeRes(), () => {
    nextCalls += 1;
  });
  assert.equal(nextCalls, 3);

  // Advancing clock past windowMs allows user-a again
  clock += 61000;
  limiter(reqA, makeRes(), () => {
    nextCalls += 1;
  });
  assert.equal(nextCalls, 4);
});

test("[MOCKED DB] AI role middlewares reject non-buyer roles on assistant and unverified operators on batch-description", async () => {
  const opId = new mongoose.Types.ObjectId().toString();
  const makeReq = (sub, email) => ({ user: { sub, email } });
  const makeRes = () => {
    let statusCode = 200;
    let body = null;
    return {
      get statusCode() {
        return statusCode;
      },
      get body() {
        return body;
      },
      status: (c) => {
        statusCode = c;
        return { json: (p) => (body = p) };
      },
    };
  };

  // Non-buyer (operator) rejected by buyer-only middleware
  const buyerOnly = createRoleMiddleware(
    { allowedRoles: ["user"] },
    async () => ({ _id: opId, email: "op@example.com", role: "operator", isVerified: true })
  );
  const res1 = makeRes();
  let next1 = false;
  await buyerOnly(makeReq(opId, "op@example.com"), res1, () => {
    next1 = true;
  });
  assert.equal(next1, false);
  assert.equal(res1.statusCode, 403);
  assert.equal(res1.body.code, "FORBIDDEN");

  // Unverified operator rejected by verifyVerifiedOperator-equivalent middleware
  const verifiedOpOnly = createRoleMiddleware(
    { allowedRoles: ["operator"], requireVerifiedOperator: true },
    async () => ({ _id: opId, email: "op@example.com", role: "operator", isVerified: false })
  );
  const res2 = makeRes();
  let next2 = false;
  await verifiedOpOnly(makeReq(opId, "op@example.com"), res2, () => {
    next2 = true;
  });
  assert.equal(next2, false);
  assert.equal(res2.statusCode, 403);
  assert.equal(res2.body.code, "OPERATOR_NOT_VERIFIED");

  // Verify mounted route stack has rate limiter and auth middlewares on both AI routes
  const layers = aiRouter.stack.filter((l) => l.route);
  assert.equal(layers.length, 2);
  for (const layer of layers) {
    assert.ok(layer.route.stack.length >= 4);
  }
});

test("[MOCKED GEMINI] generateBatchDescription enforces max length on cropName and district", async () => {
  await assert.rejects(
    () =>
      generateBatchDescription({
        cropName: "A".repeat(101),
        district: "Rajshahi",
      }),
    (err) => err.statusCode === 400 && err.code === "VALIDATION_ERROR"
  );
});
