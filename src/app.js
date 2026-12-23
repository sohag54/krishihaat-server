import express from "express";
import cors from "cors";
import { getDBState } from "./config/db.js";
import { errorHandler, notFoundHandler } from "./middlewares/errorHandler.js";
import cropRoutes from "./modules/crop/crop.route.js";
import batchRoutes from "./modules/batch/batch.route.js";
import orderRoutes from "./modules/order/order.route.js";
import paymentRoutes from "./modules/payment/payment.route.js";
import userRoutes from "./modules/user/user.route.js";
import operatorRoutes from "./modules/batch/operator.route.js";
import adminRoutes from "./modules/admin/admin.route.js";
import aiRoutes from "./modules/ai/ai.route.js";

const app = express();

const allowedOrigins = [
  ...(process.env.CLIENT_URL ? process.env.CLIENT_URL.split(",") : []),
  ...(process.env.CLIENT_URLS ? process.env.CLIENT_URLS.split(",") : []),
  "http://localhost:3000",
]
  .map((o) => o.trim().replace(/\/$/, ""))
  .filter(Boolean);

const SSLCOMMERZ_CALLBACK_PATHS = new Set([
  "/api/payment/success",
  "/api/payment/fail",
  "/api/payment/cancel",
  "/api/payment/ipn",
]);

function isSslCommerzCallbackRequest(req) {
  const normalizedPath =
    req.path.length > 1 ? req.path.replace(/\/+$/, "") : req.path;
  return req.method === "POST" && SSLCOMMERZ_CALLBACK_PATHS.has(normalizedPath);
}

const strictCorsMiddleware = cors({
  origin(origin, callback) {
    // Allow server-to-server requests (no Origin header) or configured origins
    if (!origin || allowedOrigins.includes(origin)) {
      return callback(null, true);
    }
    return callback(new Error(`CORS policy blocked origin: ${origin}`));
  },
  credentials: true,
});

app.use((req, res, next) => {
  // SSLCommerz success/fail/cancel/ipn arrive as cross-site form POSTs with Origin: https://sandbox.sslcommerz.com
  if (isSslCommerzCallbackRequest(req)) {
    return next();
  }
  return strictCorsMiddleware(req, res, next);
});

// Parse JSON and SSLCommerz form-encoded POST bodies
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Health check endpoint
app.get("/api/health", (_req, res) => {
  res.status(200).json({
    success: true,
    status: "ok",
    service: "krishihaat-server",
    database: getDBState(),
    timestamp: new Date().toISOString(),
  });
});

// Phase 2, 3 & 4 routes
app.use("/api/crops", cropRoutes);
app.use("/api/batches", batchRoutes);
app.use("/api/orders", orderRoutes);
app.use("/api/payment", paymentRoutes);
app.use("/api/payments", paymentRoutes);
app.use("/api/users", userRoutes);
app.use("/api/operator", operatorRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/ai", aiRoutes);

// 404 & Global Error Handling
app.use(notFoundHandler);
app.use(errorHandler);

export default app;
