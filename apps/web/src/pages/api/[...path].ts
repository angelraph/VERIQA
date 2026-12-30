import type { NextApiRequest, NextApiResponse } from "next";
import { app, setWaitUntil } from "@veriga/indexer";

/// The Veriga API (indexer, relayer, statements, traction) runs inside the
/// site as one serverless function, so there is no separate server to host.
export const config = {
  api: { bodyParser: false, externalResolver: true },
  maxDuration: 60,
};

type VercelContext = { get?: () => { waitUntil?: (work: Promise<unknown>) => void } | undefined };

export default function handler(req: NextApiRequest, res: NextApiResponse) {
  const vercel = (globalThis as Record<symbol, unknown>)[Symbol.for("@vercel/request-context")] as VercelContext | undefined;
  const context = vercel?.get?.();
  setWaitUntil(req, context?.waitUntil?.bind(context));
  return new Promise<void>((resolve) => {
    res.on("finish", resolve);
    res.on("close", resolve);
    app(req as never, res as never);
  });
}
