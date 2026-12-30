import type { Request } from "express";

type WaitUntil = (work: Promise<unknown>) => void;

/// Vercel keeps a finished request's server awake only for work handed to
/// `waitUntil`. The site's API route puts it on the request.
export function setWaitUntil(req: object, fn: WaitUntil | undefined): void {
  (req as { waitUntil?: WaitUntil }).waitUntil = fn;
}

/// Lets work finish after the answer is sent. Returns false when the server may
/// be frozen first, so the caller has to wait for it instead.
export function later(req: Request | undefined, work: Promise<unknown>): boolean {
  const safe = work.catch(() => undefined);
  const fn = (req as { waitUntil?: WaitUntil } | undefined)?.waitUntil;
  if (fn) {
    fn(safe);
    return true;
  }
  return !process.env.VERCEL;
}
