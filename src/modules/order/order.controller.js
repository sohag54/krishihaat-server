import * as orderService from "./order.service.js";

export async function createOrder(req, res, next) {
  try {
    const result = await orderService.createPreOrder(req.body, req.dbUser);
    res.status(201).json({ success: true, ...result });
  } catch (error) {
    next(error);
  }
}

export async function getMyOrders(req, res, next) {
  try {
    const orders = await orderService.getMyOrders(req.dbUser.email, {
      status: req.query.status,
    });
    res.status(200).json({ success: true, orders });
  } catch (error) {
    next(error);
  }
}

export async function getOrderByTran(req, res, next) {
  try {
    const result = await orderService.getOrderByTranId(
      req.params.tranId,
      req.dbUser.email
    );
    res.status(200).json({ success: true, ...result });
  } catch (error) {
    next(error);
  }
}

export async function submitReview(req, res, next) {
  try {
    const order = await orderService.submitOrderReview(
      req.params.id,
      req.body,
      req.dbUser.email
    );
    res.status(200).json({ success: true, order });
  } catch (error) {
    next(error);
  }
}
