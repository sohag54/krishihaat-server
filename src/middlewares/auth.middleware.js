import jwt from "jsonwebtoken";
import User from "../modules/user/user.model.js";

export const JWT_ISSUER = "krishihaat-client";
export const JWT_AUDIENCE = "krishihaat-api";
export const JWT_ALGORITHM = "HS256";

function getJwtSecret() {
  const secret = process.env.JWT_SECRET?.trim();
  if (!secret) {
    throw new Error("JWT_SECRET is not configured on the server.");
  }
  return secret;
}

/**
 * Verifies the Bearer JWT (signature, expiry, issuer, audience, HS256).
 * Attaches only identity claims ({ sub, email }) to req.user.
 * Role and isVerified are NEVER trusted from JWT claims.
 */
export function verifyToken(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return res.status(401).json({
      success: false,
      message: "Authentication required. Missing Bearer token.",
      code: "UNAUTHORIZED",
    });
  }

  const token = authHeader.slice(7).trim();
  if (!token) {
    return res.status(401).json({
      success: false,
      message: "Authentication required. Empty Bearer token.",
      code: "UNAUTHORIZED",
    });
  }

  let secret;
  try {
    secret = getJwtSecret();
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message || "Server authentication misconfiguration.",
      code: "SERVER_MISCONFIGURED",
    });
  }

  try {
    const decoded = jwt.verify(token, secret, {
      algorithms: [JWT_ALGORITHM],
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
    });

    if (!decoded || typeof decoded !== "object" || !decoded.sub || !decoded.email) {
      return res.status(401).json({
        success: false,
        message: "Invalid token payload.",
        code: "UNAUTHORIZED",
      });
    }

    req.user = {
      sub: String(decoded.sub),
      email: String(decoded.email).toLowerCase().trim(),
    };
    return next();
  } catch (error) {
    const isExpired = error?.name === "TokenExpiredError";
    return res.status(401).json({
      success: false,
      message: isExpired ? "Token expired." : "Invalid authentication token.",
      code: isExpired ? "TOKEN_EXPIRED" : "UNAUTHORIZED",
    });
  }
}

/**
 * Creates a role-checking middleware that fetches the authoritative user record
 * from MongoDB by req.user.email.
 */
export function createRoleMiddleware(
  { allowedRoles = null, requireVerifiedOperator = false } = {},
  findUserByEmail = (email) => User.findOne({ email }).lean()
) {
  return async function authorizeRole(req, res, next) {
    if (!req.user?.email) {
      return res.status(401).json({
        success: false,
        message: "Authentication required.",
        code: "UNAUTHORIZED",
      });
    }

    try {
      const dbUser = await findUserByEmail(req.user.email);
      if (!dbUser) {
        return res.status(403).json({
          success: false,
          message: "Access forbidden. User account not found.",
          code: "FORBIDDEN",
        });
      }

      if (allowedRoles && !allowedRoles.includes(dbUser.role)) {
        return res.status(403).json({
          success: false,
          message: "Access forbidden. Insufficient role permissions.",
          code: "FORBIDDEN",
        });
      }

      if (requireVerifiedOperator && dbUser.role === "operator" && !dbUser.isVerified) {
        return res.status(403).json({
          success: false,
          message: "Operator account is waiting for admin verification.",
          code: "OPERATOR_NOT_VERIFIED",
        });
      }

      req.dbUser = dbUser;
      return next();
    } catch (error) {
      return next(error);
    }
  };
}

export const verifyAuthenticated = createRoleMiddleware();
export const verifyUser = createRoleMiddleware({ allowedRoles: ["user"] });
export const verifyOperator = createRoleMiddleware({ allowedRoles: ["operator"] });
export const verifyVerifiedOperator = createRoleMiddleware({
  allowedRoles: ["operator"],
  requireVerifiedOperator: true,
});
export const verifyAdmin = createRoleMiddleware({ allowedRoles: ["admin"] });
