import { describe, expect, it, vi } from "vitest";
import express, { Router } from "express";
import request from "supertest";
import { catchAsync, clean, cleanPath, describeAction } from "../src/log";

describe("log cleaning", () => {
  it("removes keys, signatures, emails, links, amounts and quoted text", () => {
    const key = "0x" + "ab".repeat(32);
    const out = clean(`failed for "Mama Chidi" ada@shop.ng key ${key} at postgres://u:secret@host/db amount 7164840`);
    for (const secret of ["Chidi", "ada@", "abab", "secret", "7164840"]) expect(out).not.toContain(secret);
    expect(out).toContain("failed for");
  });

  it("keeps only the problem from a database error, never the query values", () => {
    const out = clean('Invalid `db.debt.create()` invocation:\n\n{ data: { customerLabel: "Chidi", note: "rice" } }\n\nArgument `amount` is missing.');
    expect(out).toBe("Argument `amount` is missing.");
  });

  it("drops the query, the hash and long ids from a path", () => {
    expect(cleanPath("/d#" + "ab".repeat(16))).toBe("/d");
    expect(cleanPath("/m/0x" + "1".repeat(40) + "?x=1")).toBe("/m/[id]");
    expect(cleanPath("https://evil.example")).toBeNull();
  });
});

describe("action names", () => {
  const wallet = "0x" + "1".repeat(40);
  it("names sales and signed actions, and skips reads", () => {
    const saleRef = "0x" + "2".repeat(64);
    expect(describeAction("/api/relay/sale", { merchant: wallet, saleRef }, {})).toEqual({ action: "sale.record", wallet, ref: saleRef });
    const id = "ab".repeat(16);
    const payload = JSON.stringify({ id, customerLabel: "Chidi" });
    expect(describeAction("/api/growth/debts", { action: "debt.create", signer: wallet, payload }, {})).toEqual({ action: "debt.create", wallet, ref: id });
    expect(describeAction("/api/growth/debts/list", { action: "debt.list", signer: wallet, payload: "{}" }, {})).toBeNull();
    expect(describeAction("/api/growth/debts", { action: "<script>", payload: "no" }, {})).toBeNull();
  });
});

describe("catchAsync", () => {
  it("answers with an error instead of leaving the phone waiting", async () => {
    const r = Router();
    r.get("/boom", async () => {
      throw new Error("db down");
    });
    const app = express().use(catchAsync(r));
    const handler = vi.fn();
    app.use((err: Error, _q: express.Request, res: express.Response, _n: express.NextFunction) => {
      handler(err.message);
      res.status(500).json({ error: "x" });
    });
    expect((await request(app).get("/boom").timeout(2000)).status).toBe(500);
    expect(handler).toHaveBeenCalledWith("db down");
  });
});
