import { Router } from "express";
import { logError } from "../log";
import { RateLimiter } from "../relayer/policy";
import { SharedRateLimiter } from "../relayer/sharedLimiter";

/// Errors sent by people's phones, so a broken page is known about even when
/// nobody reports it. The address is only used in memory to limit how many one
/// device can send. It is never saved.
export const logRouter = Router();

const perDevice = new RateLimiter(10, 3_600_000);
const everyone = new SharedRateLimiter("client-errors", 500, 86_400_000);

logRouter.post("/error", async (req, res) => {
  const { message, path } = req.body ?? {};
  const device = String(req.headers["x-forwarded-for"] ?? req.socket.remoteAddress ?? "unknown").split(",")[0].trim();
  if (typeof message === "string" && message.trim() && perDevice.take(device) && (await everyone.take("all"))) {
    await logError("web", { message }, path);
  }
  res.status(204).end();
});
