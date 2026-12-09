import { db } from "../db";
import { RateLimiter } from "./policy";

/// Rate limit shared by every serverless instance. On Vercel each instance has
/// its own memory, so an in-memory limit alone can be dodged by spreading
/// requests out. Each hit is a row in Postgres; the in-memory limiter still
/// runs first, so a burst on one instance never even reaches the database. If
/// the database is unreachable, the in-memory limit is what applies.
export class SharedRateLimiter {
  private readonly memory: RateLimiter;

  constructor(
    private readonly name: string,
    private readonly limit: number,
    private readonly windowMs: number
  ) {
    this.memory = new RateLimiter(limit, windowMs);
  }

  async take(key: string, now = Date.now()): Promise<boolean> {
    if (!this.memory.take(key, now)) return false;
    const bucket = `${this.name}:${key.toLowerCase()}`;
    try {
      const recent = await db.rateHit.count({ where: { bucket, at: { gte: new Date(now - this.windowMs) } } });
      if (recent >= this.limit) return false;
      await db.rateHit.create({ data: { bucket, at: new Date(now) } });
      // Old rows are only needed for the longest window (a day); trim now and then.
      if (Math.random() < 0.02) {
        await db.rateHit.deleteMany({ where: { at: { lt: new Date(now - 2 * 86_400_000) } } }).catch(() => undefined);
      }
      return true;
    } catch {
      return true;
    }
  }
}
