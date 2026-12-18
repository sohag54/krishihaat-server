import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import {
  askHarvestAssistant,
  generateBatchDescription,
  generateGeminiText,
} from "../src/modules/ai/ai.service.js";
import { submitOrderReview } from "../src/modules/order/order.service.js";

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
