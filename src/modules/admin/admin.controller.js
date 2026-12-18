import * as adminService from "./admin.service.js";

export async function getStats(_req, res, next) {
  try {
    const stats = await adminService.getAdminStats();
    res.status(200).json({ success: true, stats });
  } catch (error) {
    next(error);
  }
}

export async function getUsers(req, res, next) {
  try {
    const users = await adminService.listAllUsers({ role: req.query.role });
    res.status(200).json({ success: true, users });
  } catch (error) {
    next(error);
  }
}

export async function verifyOperatorAccount(req, res, next) {
  try {
    const user = await adminService.setOperatorVerification(
      req.params.id,
      req.body?.isVerified
    );
    res.status(200).json({ success: true, user });
  } catch (error) {
    next(error);
  }
}

export async function getBatches(req, res, next) {
  try {
    const batches = await adminService.listAllBatches({ status: req.query.status });
    res.status(200).json({ success: true, batches });
  } catch (error) {
    next(error);
  }
}

export async function getPayments(req, res, next) {
  try {
    const result = await adminService.listAllPayments({ status: req.query.status });
    res.status(200).json({ success: true, ...result });
  } catch (error) {
    next(error);
  }
}
