import test from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import { buildBatchQuery, getBatchSort, getBatchById } from "../src/modules/batch/batch.service.js";
import { deleteCrop } from "../src/modules/crop/crop.service.js";

test("buildBatchQuery builds MongoDB filter for open, inStockOnly, category, district, and safe search regex", () => {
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
  assert.ok(filtered.$or[0].title instanceof RegExp);
  assert.equal(filtered.$or[0].title.test("Himsagar (Mango)"), true);
});

test("getBatchSort maps all Challenge 1 sort options accurately", () => {
  assert.deepEqual(getBatchSort("price-asc"), { pricePerKg: 1, createdAt: -1 });
  assert.deepEqual(getBatchSort("price-desc"), { pricePerKg: -1, createdAt: -1 });
  assert.deepEqual(getBatchSort("harvest-asc"), { harvestDate: 1, createdAt: -1 });
  assert.deepEqual(getBatchSort("latest"), { createdAt: -1 });
  assert.deepEqual(getBatchSort(undefined), { createdAt: -1 });
});

test("[MOCKED DB] deleteCrop blocks deletion when batches reference the crop", async () => {
  const cropId = new mongoose.Types.ObjectId().toString();
  await assert.rejects(
    async () => {
      await deleteCrop(cropId, { batchExists: async () => ({ _id: "b1" }) });
    },
    (err) => err.statusCode === 400 && err.code === "CROP_IN_USE"
  );
});

test("getBatchById rejects invalid ObjectId with 400 INVALID_ID", async () => {
  await assert.rejects(
    async () => {
      await getBatchById("not-a-valid-object-id");
    },
    (err) => err.statusCode === 400 && err.code === "INVALID_ID"
  );
});
