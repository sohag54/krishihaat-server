import * as aiService from "./ai.service.js";

export async function assistant(req, res, next) {
  try {
    const result = await aiService.askHarvestAssistant(req.body);
    res.status(200).json({ success: true, ...result });
  } catch (error) {
    next(error);
  }
}

export async function batchDescription(req, res, next) {
  try {
    const result = await aiService.generateBatchDescription(req.body);
    res.status(200).json({ success: true, ...result });
  } catch (error) {
    next(error);
  }
}
