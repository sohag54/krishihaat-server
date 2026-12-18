import mongoose from "mongoose";

const READY_STATE_LABELS = {
  0: "disconnected",
  1: "connected",
  2: "connecting",
  3: "disconnecting",
};

/**
 * Connects Mongoose to MongoDB using MONGODB_URI from environment variables.
 * In development, logs a warning instead of crashing if MONGODB_URI is not yet set.
 */
export async function connectDB() {
  const uri = process.env.MONGODB_URI?.trim();

  if (!uri) {
    const message =
      "MONGODB_URI is not set in environment variables. Skipping database connection.";
    if (process.env.NODE_ENV === "production") {
      throw new Error(message);
    }
    console.warn(`[DB] ${message}`);
    return { connected: false, state: "disconnected" };
  }

  try {
    const conn = await mongoose.connect(uri);
    console.log(`[DB] MongoDB connected: ${conn.connection.host}`);
    return { connected: true, state: "connected", host: conn.connection.host };
  } catch (error) {
    console.error(`[DB] MongoDB connection failed: ${error.message}`);
    throw error;
  }
}

/**
 * Returns the current human-readable Mongoose connection state.
 */
export function getDBState() {
  return READY_STATE_LABELS[mongoose.connection.readyState] || "unknown";
}
