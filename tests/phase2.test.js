import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import {
  buildBatchQuery,
  getBatchSort,
  getBatchById,
  getFarmRatingsByOperator,
  listBatches,
} from "../src/modules/batch/batch.service.js";
import {
  createCrop,
  updateCrop,
  deleteCrop,
  parseStrictBoolean,
} from "../src/modules/crop/crop.service.js";

test("parseStrictBoolean accepts booleans and 'true'/'false' strings, rejects invalid values", () => {
  assert.equal(parseStrictBoolean(true), true);
  assert.equal(parseStrictBoolean(false), false);
  assert.equal(parseStrictBoolean("true"), true);
  assert.equal(parseStrictBoolean("false"), false);

  for (const invalid of ["yes", "no", "1", "0", "", 1, null, {}]) {
    assert.throws(
      () => parseStrictBoolean(invalid, "isActive"),
      (err) => err.statusCode === 400 && err.code === "VALIDATION_ERROR"
    );
  }
});

test("[MOCKED DB] createCrop validates payload, category, strict boolean, and duplicates", async () => {
  // Missing / empty fields
  await assert.rejects(
    () => createCrop({ name: "  ", category: "Fruit" }),
    (err) => err.statusCode === 400 && err.code === "VALIDATION_ERROR"
  );

  // Invalid category
  await assert.rejects(
    () =>
      createCrop({
        name: "Mango",
        category: "InvalidCategory",
        image: "https://example.com/a.jpg",
        season: "May-Jul",
        description: "Sweet",
      }),
    (err) => err.statusCode === 400 && err.code === "VALIDATION_ERROR"
  );

  // Invalid isActive string
  await assert.rejects(
    () =>
      createCrop({
        name: "Mango",
        category: "Fruit",
        image: "https://example.com/a.jpg",
        season: "May-Jul",
        description: "Sweet",
        isActive: "not-a-boolean",
      }),
    (err) => err.statusCode === 400 && err.code === "VALIDATION_ERROR"
  );

  // String "false" must become boolean false (never true)
  const created = await createCrop(
    {
      name: "  Himsagar Mango ",
      category: "Fruit",
      image: "https://example.com/a.jpg",
      season: "May-Jul",
      description: "Sweet",
      isActive: "false",
    },
    {
      findByName: async () => null,
      createRecord: async (doc) => doc,
    }
  );
  assert.equal(created.name, "Himsagar Mango");
  assert.equal(created.isActive, false);

  // Duplicate pre-check
  await assert.rejects(
    () =>
      createCrop(
        {
          name: "Himsagar Mango",
          category: "Fruit",
          image: "https://example.com/a.jpg",
          season: "May-Jul",
          description: "Sweet",
        },
        { findByName: async () => ({ _id: "existing" }) }
      ),
    (err) => err.statusCode === 400 && err.code === "DUPLICATE_CROP"
  );

  // MongoDB E11000 duplicate-key error
  await assert.rejects(
    () =>
      createCrop(
        {
          name: "Himsagar Mango",
          category: "Fruit",
          image: "https://example.com/a.jpg",
          season: "May-Jul",
          description: "Sweet",
        },
        {
          findByName: async () => null,
          createRecord: async () => {
            const err = new Error("duplicate key");
            err.code = 11000;
            throw err;
          },
        }
      ),
    (err) => err.statusCode === 400 && err.code === "DUPLICATE_CROP"
  );
});

test("[MOCKED DB] updateCrop rejects empty payloads, invalid IDs/booleans/categories, and handles 404/E11000", async () => {
  const validId = new mongoose.Types.ObjectId().toString();

  await assert.rejects(
    () => updateCrop("bad-id", { name: "Lychee" }),
    (err) => err.statusCode === 400 && err.code === "INVALID_ID"
  );

  await assert.rejects(
    () => updateCrop(validId, {}),
    (err) => err.statusCode === 400 && err.code === "EMPTY_UPDATE"
  );

  await assert.rejects(
    () => updateCrop(validId, { unknownField: "ignored" }),
    (err) => err.statusCode === 400 && err.code === "EMPTY_UPDATE"
  );

  await assert.rejects(
    () => updateCrop(validId, { isActive: "invalid" }),
    (err) => err.statusCode === 400 && err.code === "VALIDATION_ERROR"
  );

  await assert.rejects(
    () => updateCrop(validId, { category: "Cars" }),
    (err) => err.statusCode === 400 && err.code === "VALIDATION_ERROR"
  );

  await assert.rejects(
    () => updateCrop(validId, { isActive: "false" }, { updateById: async () => null }),
    (err) => err.statusCode === 404 && err.code === "NOT_FOUND"
  );

  await assert.rejects(
    () =>
      updateCrop(
        validId,
        { name: "Duplicate" },
        {
          updateById: async () => {
            const err = new Error("dup");
            err.code = 11000;
            throw err;
          },
        }
      ),
    (err) => err.statusCode === 400 && err.code === "DUPLICATE_CROP"
  );
});

test("[MOCKED DB] deleteCrop blocks deletion when batches reference the crop", async () => {
  const cropId = new mongoose.Types.ObjectId().toString();
  await assert.rejects(
    () => deleteCrop(cropId, { batchExists: async () => ({ _id: "b1" }) }),
    (err) => err.statusCode === 400 && err.code === "CROP_IN_USE"
  );
});

test("buildBatchQuery and getBatchSort handle filters, safe search regex, and all sort modes", () => {
  const defaultQuery = buildBatchQuery();
  assert.deepEqual(defaultQuery, { status: "open" });

  const filtered = buildBatchQuery({
    search: "Himsagar (Mango)",
    category: "Fruit",
    district: "Rajshahi",
    inStockOnly: "true",
  });
  assert.equal(filtered.status, "open");
  assert.deepEqual(filtered.availableKg, { $gt: 0 });
  assert.equal(filtered.category, "Fruit");
  assert.equal(filtered.district, "Rajshahi");
  assert.equal(filtered.$or.length, 2);
  assert.equal(filtered.$or[0].title.test("Himsagar (Mango)"), true);

  assert.deepEqual(getBatchSort("price-asc"), { pricePerKg: 1, createdAt: -1 });
  assert.deepEqual(getBatchSort("price-desc"), { pricePerKg: -1, createdAt: -1 });
  assert.deepEqual(getBatchSort("harvest-asc"), { harvestDate: 1, createdAt: -1 });
  assert.deepEqual(getBatchSort("latest"), { createdAt: -1 });
});

test("[MOCKED DB] listBatches enforces pagination boundaries and attaches farm ratings", async () => {
  let capturedSkip = -1;
  let capturedLimit = -1;

  const result = await listBatches(
    { page: -5, limit: 500, category: "Fruit" },
    {
      findBatches: async (_q, _sort, skip, limit) => {
        capturedSkip = skip;
        capturedLimit = limit;
        return [
          { _id: "b1", operatorEmail: "farm1@example.com", title: "Mango 1" },
          { _id: "b2", operatorEmail: "farm2@example.com", title: "Mango 2" },
        ];
      },
      countBatches: async () => 23,
      getRatings: async () =>
        new Map([["farm1@example.com", { farmRating: 4.7, reviewCount: 3 }]]),
    }
  );

  assert.equal(result.page, 1);
  assert.equal(capturedSkip, 0);
  assert.equal(capturedLimit, 50); // Capped at 50
  assert.equal(result.total, 23);
  assert.equal(result.totalPages, 1);
  assert.equal(result.batches[0].farmRating, 4.7);
  assert.equal(result.batches[0].reviewCount, 3);
  assert.equal(result.batches[1].farmRating, null);
  assert.equal(result.batches[1].reviewCount, 0);
});

test("[MOCKED DB] getFarmRatingsByOperator and getBatchById enforce delivered-order review eligibility", async () => {
  let capturedPipeline = null;
  const map = await getFarmRatingsByOperator(["farm@example.com"], async (pipeline) => {
    capturedPipeline = pipeline;
    return [{ _id: "farm@example.com", avgRating: 4.66, reviewCount: 2 }];
  });

  assert.equal(capturedPipeline[0].$match.status, "delivered");
  assert.deepEqual(capturedPipeline[0].$match["review.rating"], { $gte: 1, $lte: 5 });
  assert.equal(map.get("farm@example.com").farmRating, 4.7);

  const validId = new mongoose.Types.ObjectId().toString();
  await assert.rejects(
    () => getBatchById("not-a-valid-object-id"),
    (err) => err.statusCode === 400 && err.code === "INVALID_ID"
  );

  await assert.rejects(
    () => getBatchById(validId, { findBatch: async () => null }),
    (err) => err.statusCode === 404 && err.code === "NOT_FOUND"
  );

  const detail = await getBatchById(validId, {
    findBatch: async () => ({ _id: validId, operatorEmail: "farm@example.com" }),
    getRatings: async () =>
      new Map([["farm@example.com", { farmRating: 4.6, reviewCount: 2 }]]),
    findEligibleReviews: async () => [
      {
        buyerName: "Amina",
        review: { rating: 5, comment: "Fresh!", createdAt: new Date("2026-06-01") },
      },
    ],
  });
  assert.equal(detail.farmRating, 4.6);
  assert.equal(detail.reviews.length, 1);
  assert.equal(detail.reviews[0].rating, 5);
});
