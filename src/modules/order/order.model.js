import mongoose from "mongoose";

const reviewSubSchema = new mongoose.Schema(
  {
    rating: {
      type: Number,
      required: true,
      min: 1,
      max: 5,
    },
    comment: {
      type: String,
      default: "",
      maxlength: 500,
      trim: true,
    },
    createdAt: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: false }
);

const orderSchema = new mongoose.Schema(
  {
    batchId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Batch",
      required: true,
    },
    batchTitle: {
      type: String,
      required: true,
      trim: true,
    },
    cropName: {
      type: String,
      required: true,
      trim: true,
    },
    image: {
      type: String,
      required: true,
      trim: true,
    },
    harvestDate: {
      type: Date,
      required: true,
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
    buyerName: {
      type: String,
      required: true,
      trim: true,
    },
    buyerEmail: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
    },
    buyerPhone: {
      type: String,
      required: true,
      trim: true,
    },
    deliveryAddress: {
      type: String,
      required: true,
      trim: true,
    },
    deliveryDistrict: {
      type: String,
      required: true,
      trim: true,
    },
    quantityKg: {
      type: Number,
      required: true,
      min: 1,
      validate: {
        validator: Number.isInteger,
        message: "quantityKg must be a whole number",
      },
    },
    pricePerKg: {
      type: Number,
      required: true,
      validate: {
        validator: (v) => typeof v === "number" && v > 0,
        message: "pricePerKg must be greater than 0",
      },
    },
    deliveryCharge: {
      type: Number,
      required: true,
      min: 0,
    },
    totalAmount: {
      type: Number,
      required: true,
      min: 0,
    },
    status: {
      type: String,
      required: true,
      enum: ["pending", "confirmed", "dispatched", "delivered", "failed", "cancelled"],
      default: "pending",
    },
    paymentStatus: {
      type: String,
      required: true,
      enum: ["unpaid", "paid", "refund_pending"],
      default: "unpaid",
    },
    tranId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    review: {
      type: reviewSubSchema,
      default: null,
    },
  },
  {
    collection: "orders",
    timestamps: { createdAt: true, updatedAt: false },
  }
);

orderSchema.index({ buyerEmail: 1, createdAt: -1 });
orderSchema.index({ batchId: 1, status: 1 });
orderSchema.index({ operatorEmail: 1, status: 1 });

export const Order = mongoose.models.Order || mongoose.model("Order", orderSchema);
export default Order;
