// Overpayments. Extra money on a paid invoice is either refunded or moved to the
// buyer's other invoices as credit. Uses helpers from app.js.

// Money from this invoice that is now counted on other invoices.
const creditUsed = (doc) =>
  doc.id
    ? library.invoices
      .flatMap((d) => d.receipts ?? [])
      .filter((r) => r.fromId === doc.id)
      .reduce((sum, r) => sum + toUnits(toNumber(r.amount), doc.currency), 0)
    : 0;

const refundedUnits = (doc) =>
  (doc.refunds ?? []).reduce((sum, r) => sum + toUnits(toNumber(r.amount), doc.currency), 0);

// Extra money still waiting to be refunded or moved.
const excessUnits = (doc) =>
  doc.status === "paid"
    ? Math.max(0, receivedUnits(doc) - totals(doc).total - creditUsed(doc) - refundedUnits(doc))
    : 0;

const sameBuyer = (a, b) =>
  a.currency === b.currency && a.buyer.name.trim() !== "" &&
  a.buyer.name.trim().toLowerCase() === b.buyer.name.trim().toLowerCase();

const byAge = (a, b) => a.date.localeCompare(b.date) || a.number.localeCompare(b.number, undefined, { numeric: true });

// Credit that is waiting to come off this invoice.
function pendingCredits(doc) {
  let owed = balanceUnits(doc);
  const credits = [];
  const sources = library.invoices
    .filter((s) => s.id !== doc.id && s.overpay === "carry" && sameBuyer(s, doc))
    .sort(byAge);
  for (const source of sources) {
    const units = Math.min(owed, excessUnits(source));
    if (units <= 0) continue;
    owed -= units;
    credits.push({ date: isoDate(), amount: String(units / unitsPer(doc.currency)), from: source.number, fromId: source.id });
  }
  return credits;
}

// An invoice that has not gone out yet shows the credit it is going to get.
function withCredit(doc) {
  if (ISSUED_STATUSES.includes(doc.status)) return doc;
  const credits = pendingCredits(doc);
  return credits.length ? { ...doc, receipts: [...(doc.receipts ?? []), ...credits] } : doc;
}

function applyCredits(record) {
  const credits = pendingCredits(record);
  if (!credits.length) return;
  const receipts = [...(record.receipts ?? []), ...credits];
  const paidOff = balanceUnits({ ...record, receipts }) === 0;
  updateRecord(record, paidOff ? { receipts, status: "paid", paidDate: isoDate() } : { receipts });
}

// Leaving "paid" would strand money that has already been moved or refunded.
function mayLeavePaid(doc, status) {
  if (doc.status !== "paid" || status === "paid" || !(creditUsed(doc) || refundedUnits(doc))) return true;
  alert(`Extra money from invoice ${doc.number} has already been refunded or moved to another invoice. Undo that first.`);
  return false;
}

// A draft or cancelled invoice gives its credit back.
const receiptsFor = (receipts, status) =>
  status === "draft" || status === "cancelled" ? (receipts ?? []).filter((r) => !r.fromId) : receipts ?? [];

// An invoice marked paid by hand may not list the money; fill that in before adding more.
function settledReceipts(record) {
  const owed = balanceUnits(record);
  const receipts = [...(record.receipts ?? [])];
  if (owed > 0) receipts.push({ date: paidOn(record) || isoDate(), amount: String(owed / unitsPer(record.currency)) });
  return receipts;
}

function moveCredit(source) {
  const available = excessUnits(source);
  const shown = money(available, source.currency);
  const buyer = source.buyer.name.trim();
  if (!buyer) return alert("This invoice has no client name, so there is no next invoice to move the money to.");

  const targets = library.invoices
    .filter((d) => d.status === "unpaid" && sameBuyer(d, source) && balanceUnits(d) > 0)
    .sort(byAge);
  if (!targets.length) {
    if (confirm(`${buyer} has no unpaid invoice yet. Hold ${shown} and take it off their next one?`)) {
      updateRecord(source, { overpay: "carry" });
    }
    return;
  }

  let left = available;
  const names = [];
  for (const target of targets) {
    if (left <= 0) break;
    names.push(target.number);
    left -= balanceUnits(target);
  }
  if (!confirm(`Move ${left > 0 ? money(available - left, source.currency) : shown} to invoice ${names.join(", ")}?` +
    (left > 0 ? ` The other ${money(left, source.currency)} will wait for their next invoice.` : ""))) return;
  updateRecord(source, { overpay: "carry" });
  targets.forEach(applyCredits);
}

function markRefunded(record) {
  const units = excessUnits(record);
  if (!confirm(`Have you refunded ${money(units, record.currency)} to ${record.buyer.name || "the client"}?`)) return;
  const refunds = [...(record.refunds ?? []), { date: isoDate(), amount: String(units / unitsPer(record.currency)) }];
  updateRecord(record, { refunds, overpay: "refund" });
}

function undoRefund(record) {
  const last = record.refunds.at(-1);
  const shown = money(toUnits(toNumber(last.amount), record.currency), record.currency);
  if (!confirm(`Remove the record of the ${shown} refund from ${formatDate(last.date)}?`)) return;
  updateRecord(record, { refunds: record.refunds.slice(0, -1) });
}

// ---------- How it reads ----------

// The lines under the subtotal, shared by the preview, the PDF and the email.
// Each is [label, amount, isTheBigOne].
function paymentSummary(doc) {
  const show = (units) => money(units, doc.currency);
  const { total } = totals(doc);
  const paid = doc.status === "paid";
  if (!paid && (!doc.receipts?.length || doc.status === "cancelled")) return [["Total due", show(total), true]];

  const rows = [["Total", show(total)]];
  let credit = 0;
  for (const receipt of doc.receipts ?? []) {
    if (!receipt.fromId) continue;
    const units = toUnits(toNumber(receipt.amount), doc.currency);
    credit += units;
    rows.push([`Credit from ${receipt.from}`, `−${show(units)}`]);
  }
  const received = paid ? Math.max(total, receivedUnits(doc)) : receivedUnits(doc);
  if (received > credit) rows.push(["Amount paid", `−${show(received - credit)}`]);
  rows.push(["Balance due", show(Math.max(0, total - received)), true]);

  if (paid && received > total) {
    rows.push(["Overpaid", show(received - total)]);
    if (refundedUnits(doc)) rows.push(["Refunded", show(refundedUnits(doc))]);
    if (creditUsed(doc)) rows.push(["Moved to other invoices", show(creditUsed(doc))]);
    const left = excessUnits(doc);
    if (left) {
      const label = { refund: "Refund due", carry: "Credit for next invoice" }[doc.overpay] ?? "Credit on account";
      rows.push([label, show(left)]);
    }
  }
  return rows;
}

function stampText(doc) {
  if (doc.status === "cancelled") return "CANCELLED";
  if (doc.status !== "paid") return "";
  const date = paidOn(doc) ? ` ${formatDate(paidOn(doc))}` : "";
  return `${excessUnits(doc) ? "OVERPAID · " : ""}PAID${date}`;
}

// What the Paid invoices list says about extra money.
function creditLines(record) {
  const show = (units) => money(units, record.currency);
  const left = excessUnits(record);
  const buyer = record.buyer.name || "the client";
  const targets = [...new Set(library.invoices
    .filter((d) => d.receipts?.some((r) => r.fromId === record.id))
    .map((d) => d.number))];
  return [
    left > 0 && `Overpaid by ${show(left)} — ${
      record.overpay === "refund" ? `refund due to ${buyer}`
        : record.overpay === "carry" ? `will come off ${buyer}'s next invoice`
          : "move it to the next invoice or refund it"}`,
    creditUsed(record) > 0 && `${show(creditUsed(record))} moved to ${targets.join(", ")}`,
    ...(record.refunds ?? []).map((r) =>
      `Refunded ${show(toUnits(toNumber(r.amount), record.currency))} on ${formatDate(r.date)}`),
  ];
}
