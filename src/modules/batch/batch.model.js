import mongoose from "mongoose";
import { CROP_CATEGORIES } from "../crop/crop.model.js";

const batchSchema = new mongoose.Schema(
  {
    cropId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Crop",
      required: true,
    },
    cropName: {
      type: String,
      required: true,
      trim: true,
    },
    category: {
      type: String,
      required: true,
      enum: CROP_CATEGORIES,
    },
    title: {
      type: String,
      required: true,
      trim: true,
    },
    description: {
      type: String,
      required: true,
      trim: true,
    },
    image: {
      type: String,
      required: true,
      trim: true,
    },
    district: {
      type: String,
      required: true,
      trim: true,
    },
    harvestDate: {
      type: Date,
      required: true,
    },
    totalKg: {
      type: Number,
      required: true,
      validate: {
        validator: (v) => typeof v === "number" && v > 0,
        message: "totalKg must be greater than 0",
      },
    },
    availableKg: {
      type: Number,
      required: true,
      min: 0,
    },
    pricePerKg: {
      type: Number,
      required: true,
      validate: {
        validator: (v) => typeof v === "number" && v > 0,
        message: "pricePerKg must be greater than 0",
      },
    },
    minOrderKg: {
      type: Number,
      required: true,
      min: 1,
      validate: {
        validator: Number.isInteger,
        message: "minOrderKg must be a whole number",
      },
    },
    deliveryCharge: {
      type: Number,
      required: true,
      min: 0,
    },
    status: {
      type: String,
      required: true,
      enum: ["open", "dispatched", "delivered", "cancelled"],
      default: "open",
    },
    operatorName: {
      type: String,
      required: true,
      trim: true,
    },
    operatorEmail: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
    },
    farmName: {
      type: String,
      required: true,
      trim: true,
    },
  },
  {
    collection: "batches",
    timestamps: { createdAt: true, updatedAt: false },
  }
);

batchSchema.index({ status: 1, createdAt: -1 });
batchSchema.index({
  status: 1,
  category: 1,
  district: 1,
  pricePerKg: 1,
  harvestDate: 1,
});
batchSchema.index({ operatorEmail: 1, createdAt: -1 });
batchSchema.index({ title: "text", cropName: "text" });

export const Batch = mongoose.models.Batch || mongoose.model("Batch", batchSchema);
export default Batch;
