import * as userService from "./user.service.js";

export async function getMe(req, res, next) {
  try {
    const user = await userService.getMyProfile(req.dbUser);
    res.status(200).json({ success: true, user });
  } catch (error) {
    next(error);
  }
}

export async function updateProfile(req, res, next) {
  try {
    const user = await userService.updateMyProfile(req.dbUser, req.body);
    res.status(200).json({ success: true, user });
  } catch (error) {
    next(error);
  }
}
