import "dotenv/config";
import express from "express";
import cors from "cors";
import { merchantsRouter } from "./routes/merchants";
import { customersRouter } from "./routes/customers";
import { tractionRouter } from "./routes/traction";
import { relayRouter } from "./relayer/router";
import { fxRouter } from "./routes/fx";
import { receiptsRouter } from "./routes/receipts";
import { creditRouter } from "./routes/credit";
import { growthRouter } from "./routes/growth";
import { debtsRouter } from "./routes/debts";
import { friendsRouter } from "./routes/friends";
import { quickRouter } from "./routes/quick";
import { teamRouter } from "./routes/team";
import { safeRouter } from "./routes/safe";
import { logRouter } from "./routes/log";
import { actionHistory, catchAsync, deleteOldErrors, logError } from "./log";
import { syncIfStale, syncNow } from "./sync";
import { flushLedger } from "./ledger";
import { probeHealth, type HealthReport } from "./health";

const app = express();
app.use(cors());
// A big shop's encrypted customer names are longer than anything else sent here.
app.use("/api/growth/safe/names", express.json({ limit: "512kb" }));
app.use(express.json({ limit: "64kb" }));
app.use(actionHistory);

// Shallow check for uptime pings; ?deep adds the public status report used by
// the /status page. Deep results are cached briefly so polling stays cheap.
let deepCache: { at: number; body: HealthReport } | null = null;
const DEEP_CACHE_MS = 10_000;

app.get("/api/health", async (req, res) => {
  if (req.query.deep === undefined) {
    res.json({ ok: true });
    return;
  }
  res.set("Cache-Control", "no-store");
  try {
    if (!deepCache || Date.now() - deepCache.at > DEEP_CACHE_MS) {
      // Serverless has no always-on poller: let a status check catch up like any read.
      await syncIfStale().catch(() => undefined);
      deepCache = { at: Date.now(), body: await probeHealth() };
    }
    res.status(deepCache.body.ok ? 200 : 503).json(deepCache.body);
  } catch {
    res.status(503).json({ ok: false, error: "Health check failed." });
  }
});

// On serverless hosting there is no always-on poller, so reads also catch up on the
// chain, without making anyone wait (throttled and locked; see sync.ts).
// Saving something never waits for that: only reads do.
const catchUp: express.RequestHandler = (req, _res, next) => {
  if (req.method !== "GET") return next();
  syncIfStale(req)
    .catch(() => undefined)
    .finally(() => next());
};
// Public pages that are the same for everyone. Vercel keeps a copy near the visitor
// and refreshes it behind the scenes, so they open at once anywhere.
const shared = (seconds: number, stale: number): express.RequestHandler => (_req, res, next) => {
  const send = res.json.bind(res);
  res.json = (body: unknown) => {
    if (res.statusCode === 200) res.set("Cache-Control", `public, max-age=0, s-maxage=${seconds}, stale-while-revalidate=${stale}`);
    return send(body);
  };
  next();
};
app.get(["/api/merchants", "/api/traction", "/api/growth/leaderboard", "/api/credit/book"], shared(20, 3_600));

app.use(["/api/merchants", "/api/customers", "/api/traction", "/api/receipts", "/api/credit", "/api/growth"], catchUp);

// Sync job from Vercel Cron, every 30 minutes (often enough to stay close to the
// chain, rare enough to let the database sleep in between): fully catches up on the
// chain before responding. A real page request's own catch-up (see
// syncIfStale) is capped short so visitors never wait on it; relying on that
// capped call to finish "in the background" after the response is sent isn't
// safe on serverless (the function can be frozen right after responding), so
// this cron is what actually keeps the indexer caught up. Vercel signs cron
// calls with CRON_SECRET.
app.get("/api/cron/sync", async (req, res) => {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.authorization !== `Bearer ${secret}`) {
    res.status(401).json({ error: "unauthorized" });
    return;
  }
  try {
    const synced = await syncNow();
    res.json({ ok: true, ...synced, ledger: await flushLedger() });
  } catch (e) {
    await logError("cron-sync", e);
    res.status(500).json({ ok: false, error: (e as Error).message });
  }
});

// Phones call this right after a sale, so it reaches QIE in seconds. It sends only
// what already waits in the database, one server at a time, so calling it more
// does nothing. The sync job above picks up anything left.
app.post("/api/ledger/flush", async (_req, res, next) => {
  try {
    res.json(await flushLedger());
  } catch (e) {
    next(e);
  }
});

// Daily job from Vercel Cron: catch up on the chain, then checkpoint scores
// on-chain if a score publisher key is configured. Vercel signs cron calls
// with CRON_SECRET.
app.get("/api/cron/daily", async (req, res) => {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.authorization !== `Bearer ${secret}`) {
    res.status(401).json({ error: "unauthorized" });
    return;
  }
  const out: Record<string, unknown> = {};
  try {
    out.sync = await syncNow();
    out.oldErrorsDeleted = await deleteOldErrors().catch(() => 0);
    const { normalizePrivateKey } = await import("./keys");
    if (normalizePrivateKey(process.env.UPDATER_PRIVATE_KEY) ?? normalizePrivateKey(process.env.RELAYER_PRIVATE_KEY)) {
      const { publishScores } = await import("./publisher");
      out.scores = await publishScores();
    } else {
      out.scores = "skipped, no publisher key";
    }
    if (new Date().getUTCDay() === 1) {
      const { runWeeklyInsightsForAllMerchants } = await import("./insights/run");
      out.insights = await runWeeklyInsightsForAllMerchants();
    }
    res.json({ ok: true, ...out });
  } catch (e) {
    await logError("cron-daily", e);
    res.status(500).json({ ok: false, error: (e as Error).message, ...out });
  }
});

for (const r of [merchantsRouter, customersRouter, tractionRouter, relayRouter, fxRouter, receiptsRouter, creditRouter, debtsRouter, friendsRouter, quickRouter, teamRouter, safeRouter, growthRouter, logRouter]) catchAsync(r);

app.use("/api/merchants", merchantsRouter);
app.use("/api/customers", customersRouter);
app.use("/api/traction", tractionRouter);
app.use("/api/relay", relayRouter);
app.use("/api/fx", fxRouter);
app.use("/api/receipts", receiptsRouter);
app.use("/api/credit", creditRouter);
app.use("/api/growth/debts", debtsRouter);
app.use("/api/growth/friends", friendsRouter);
app.use("/api/growth/quick", quickRouter);
app.use("/api/growth/team", teamRouter);
app.use("/api/growth/safe", safeRouter);
app.use("/api/growth", growthRouter);
app.use("/api/log", logRouter);

// Last line of defense: an unexpected error answers 500 instead of stopping the process.
app.use(async (err: any, req: express.Request, res: express.Response, _next: express.NextFunction) => {
  // A malformed or oversized body is the sender's mistake, not a fault here.
  const status = err?.status >= 400 && err?.status < 500 ? err.status : 500;
  if (status === 500) await logError("api", err, req.originalUrl);
  if (!res.headersSent) res.status(status).json({ error: status === 500 ? "Something went wrong. Please try again." : "Bad request." });
});

const port = Number(process.env.PORT ?? 4000);

// Only when run directly with tsx, never when bundled into a serverless function.
if (typeof require !== "undefined" && typeof module !== "undefined" && require.main === module) {
  app.listen(port, () => {
    console.log(`[indexer] API listening on :${port}`);
  });
}

export { app };
export { setWaitUntil } from "./background";
