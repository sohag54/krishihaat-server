import * as paymentService from "./payment.service.js";

export async function paymentSuccess(req, res, next) {
  try {
    const redirectUrl = await paymentService.handlePaymentSuccess(req.body);
    res.redirect(303, redirectUrl);
  } catch (error) {
    next(error);
  }
}

export async function paymentFail(req, res, next) {
  try {
    const redirectUrl = await paymentService.handlePaymentFailureOrCancel(
      req.body,
      "FAILED"
    );
    res.redirect(303, redirectUrl);
  } catch (error) {
    next(error);
  }
}

export async function paymentCancel(req, res, next) {
  try {
    const redirectUrl = await paymentService.handlePaymentFailureOrCancel(
      req.body,
      "CANCELLED"
    );
    res.redirect(303, redirectUrl);
  } catch (error) {
    next(error);
  }
}
