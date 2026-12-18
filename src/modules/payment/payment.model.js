import mongoose from "mongoose";

const paymentSchema = new mongoose.Schema(
  {
    orderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Order",
      required: true,
    },
    batchId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Batch",
      required: true,
    },
    tranId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    valId: {
      type: String,
      default: "",
      trim: true,
    },
    amount: {
      type: Number,
      required: true,
      min: 0,
    },
    currency: {
      type: String,
      required: true,
      enum: ["BDT"],
      default: "BDT",
    },
    status: {
      type: String,
      required: true,
      enum: ["VALID", "FAILED", "CANCELLED"],
    },
    cardType: {
      type: String,
      default: "",
      trim: true,
    },
    buyerEmail: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
    },
    operatorEmail: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
    },
    cropName: {
      type: String,
      required: true,
      trim: true,
    },
  },
  {
    collection: "payments",
    timestamps: { createdAt: true, updatedAt: false },
  }
);

paymentSchema.index({ buyerEmail: 1, createdAt: -1 });
paymentSchema.index({ operatorEmail: 1, status: 1 });
paymentSchema.index({ status: 1, createdAt: -1 });

export const Payment = mongoose.models.Payment || mongoose.model("Payment", paymentSchema);
export default Payment;
