import * as batchService from "./batch.service.js";

export async function getBatches(req, res, next) {
  try {
    const result = await batchService.listBatches({
      search: req.query.search,
      category: req.query.category,
      district: req.query.district,
      sort: req.query.sort,
      page: req.query.page,
      limit: req.query.limit,
      inStockOnly: req.query.inStockOnly,
    });
    res.status(200).json({ success: true, ...result });
  } catch (error) {
    next(error);
  }
}

export async function getBatchById(req, res, next) {
  try {
    const result = await batchService.getBatchById(req.params.id);
    res.status(200).json({ success: true, ...result });
  } catch (error) {
    next(error);
  }
}

export async function getOperatorBatches(req, res, next) {
  try {
    const batches = await batchService.listOperatorBatches(req.dbUser.email);
    res.status(200).json({ success: true, batches });
  } catch (error) {
    next(error);
  }
}

export async function createBatch(req, res, next) {
  try {
    const batch = await batchService.createBatch(req.body, req.dbUser);
    res.status(201).json({ success: true, batch });
  } catch (error) {
    next(error);
  }
}

export async function updateBatch(req, res, next) {
  try {
    const batch = await batchService.updateOperatorBatch(
      req.params.id,
      req.body,
      req.dbUser.email
    );
    res.status(200).json({ success: true, batch });
  } catch (error) {
    next(error);
  }
}

export async function deleteBatch(req, res, next) {
  try {
    await batchService.deleteOperatorBatch(req.params.id, req.dbUser.email);
    res.status(200).json({ success: true, message: "Batch deleted successfully." });
  } catch (error) {
    next(error);
  }
}

export async function updateBatchStatus(req, res, next) {
  try {
    const batch = await batchService.transitionBatchStatus(
      req.params.id,
      req.body?.status,
      req.dbUser.email
    );
    res.status(200).json({ success: true, batch });
  } catch (error) {
    next(error);
  }
}

export async function getBatchOrders(req, res, next) {
  try {
    const result = await batchService.getBatchOrdersForOperator(
      req.params.id,
      req.dbUser.email
    );
    res.status(200).json({ success: true, ...result });
  } catch (error) {
    next(error);
  }
}

export async function getOperatorStats(req, res, next) {
  try {
    const stats = await batchService.getOperatorStats(req.dbUser.email);
    res.status(200).json({ success: true, stats });
  } catch (error) {
    next(error);
  }
}
