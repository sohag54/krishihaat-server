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
