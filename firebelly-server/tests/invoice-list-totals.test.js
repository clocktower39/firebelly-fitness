// The Invoices page headline ("Collected this year", Outstanding, Overdue) must cover every
// invoice, not the capped page of the newest ones — that cap once showed $4,890 of $21,700.
const test = require("node:test");
const assert = require("node:assert");
const mongoose = require("mongoose");

process.env.DBURL = process.env.DBURL || "mongodb://127.0.0.1:27017/firebelly-dev";
const Invoice = require("../models/invoice");
const User = require("../models/user");
const { list_invoices, invoiceListTotals } = require("../controllers/invoiceController");

const NOW = new Date("2026-12-03T18:00:00Z");
const pay = (amount, paidAt, type = "PAYMENT") => ({ amount, paidAt: new Date(paidAt), type });

test("totals: void ignored, refunds subtract, drafts owe nothing, only this year counts", () => {
  const t = invoiceListTotals(
    [
      { status: "PAID", balanceDue: 0, payments: [pay(80, "2026-03-01T12:00:00Z"), pay(20, "2026-03-02T12:00:00Z", "REFUND")] },
      { status: "PAID", balanceDue: 0, payments: [pay(500, "2025-06-01T12:00:00Z")] },
      { status: "VOID", balanceDue: 70, payments: [pay(70, "2026-04-01T12:00:00Z")] },
      { status: "SENT", balanceDue: 60, dueAt: new Date("2026-11-01T00:00:00Z"), payments: [] },
      { status: "SENT", balanceDue: 40, dueAt: new Date("2027-01-01T00:00:00Z"), payments: [] },
      { status: "DRAFT", balanceDue: 99, payments: [] },
    ],
    "America/Phoenix",
    NOW
  );
  assert.deepStrictEqual(t, { outstanding: 100, overdue: 60, collectedYTD: 60, year: 2026, count: 6 });
});

test("totals: the year boundary is the trainer's, not UTC", () => {
  // 11pm Dec 31 2025 in Phoenix is already Jan 1 2026 in UTC — it belongs to 2025.
  const inv = [{ status: "PAID", balanceDue: 0, payments: [pay(80, "2026-01-01T06:00:00Z")] }];
  assert.strictEqual(invoiceListTotals(inv, "America/Phoenix", NOW).collectedYTD, 0);
  assert.strictEqual(invoiceListTotals(inv, "UTC", NOW).collectedYTD, 80);
  assert.strictEqual(invoiceListTotals(inv, "Not/AZone", NOW).collectedYTD, 80); // bad tz falls back to UTC
});

test("list_invoices: totals cover invoices beyond the page limit", async () => {
  await mongoose.connect(process.env.DBURL);
  const trainer = await User.findOne({ email: "trainer@example.com" }).lean();
  const tid = new mongoose.Types.ObjectId(); // a throwaway trainer id so real dev invoices don't interfere
  const made = [];
  try {
    const year = new Date().getUTCFullYear();
    for (let i = 0; i < 5; i += 1) {
      const doc = await Invoice.create({
        trainerId: tid, clientId: trainer._id, billToType: "CLIENT", billToName: "Totals Test",
        invoiceNumber: `TOT-${Math.random().toString(36).slice(2, 9).toUpperCase()}`, status: "PAID", currency: "USD",
        source: "STANDARD", issuedAt: new Date(Date.UTC(year, 5, 1 + i)), subtotal: 100, tax: 0, discount: 0, total: 100,
        amountPaid: 100, balanceDue: 0, createdBy: trainer._id,
        lineItems: [{ itemType: "CUSTOM", description: "Session", quantity: 1, unitPrice: 100, lineTotal: 100 }],
        payments: [{ amount: 100, paidAt: new Date(Date.UTC(year, 5, 1 + i, 18)), type: "PAYMENT", method: "CASH" }],
      });
      made.push(doc._id);
    }
    let payload = null;
    const res = { locals: { user: { _id: tid, isTrainer: true } }, status() { return this; }, json(v) { payload = v; return this; } };
    await list_invoices({ body: { trainerId: String(tid), limit: 2 } }, res, (e) => { throw e; });
    assert.strictEqual(payload.invoices.length, 2);
    assert.strictEqual(payload.totalCount, 5);
    assert.strictEqual(payload.totals.collectedYTD, 500);
  } finally {
    await Invoice.deleteMany({ _id: { $in: made } });
    await mongoose.disconnect();
  }
});
