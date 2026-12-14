// The Financial Overview page. Uses helpers from app.js (el, money, totals, library and so on).

const PERIODS = [
  ["all", "All time"],
  ["year", "This year"],
  ["90", "Last 90 days"],
  ["30", "Last 30 days"],
];
let statsPeriod = "all";

const dayNumber = (iso) => Date.parse(`${iso}T00:00:00Z`) / 86400000;
const daysBetween = (from, to) => Math.round(dayNumber(to) - dayNumber(from));

// Invoices paid before payment dates were recorded may have none.
const paidOn = (doc) => doc.paidDate || (doc.receipts ?? []).map((r) => r.date).sort().at(-1) || "";

// Days from sending (or the invoice date, if never marked sent) to payment.
function daysToPay(doc) {
  const from = doc.sent || doc.date;
  const to = paidOn(doc);
  return from && to ? Math.max(0, daysBetween(from, to)) : null;
}

function inPeriod(doc) {
  if (statsPeriod === "all") return true;
  if (statsPeriod === "year") return doc.date?.slice(0, 4) === isoDate().slice(0, 4);
  return doc.date >= isoDate(-Number(statsPeriod)) && doc.date <= isoDate();
}

// Adds up a set of invoices that share one currency.
function summarize(records) {
  const sum = {
    count: records.length, invoiced: 0, collected: 0, outstanding: 0, overdue: 0,
    paid: 0, unpaid: 0, overdueCount: 0, overpaid: 0, days: [], onTime: 0, dated: 0,
  };
  for (const doc of records) {
    const total = totals(doc).total;
    sum.invoiced += total;
    if (doc.status === "paid") {
      sum.paid++;
      sum.collected += total;
      sum.overpaid += excessUnits(doc);
      const days = daysToPay(doc);
      if (days !== null) sum.days.push(days);
      if (paidOn(doc) && doc.dueDate) {
        sum.dated++;
        if (paidOn(doc) <= doc.dueDate) sum.onTime++;
      }
    } else {
      sum.unpaid++;
      sum.collected += Math.min(total, receivedUnits(doc));
      sum.outstanding += balanceUnits(doc);
      if (doc.dueDate && doc.dueDate < isoDate() && balanceUnits(doc) > 0) {
        sum.overdue += balanceUnits(doc);
        sum.overdueCount++;
      }
    }
  }
  return sum;
}

const averageDays = (days) =>
  days.length ? `${Math.round((days.reduce((a, b) => a + b, 0) / days.length) * 10) / 10} days` : "—";

function groupBy(list, keyOf) {
  const groups = new Map();
  for (const item of list) {
    const key = keyOf(item);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  return [...groups.values()];
}

function statsTable(title, headings, rows, note) {
  return card(
    el("h3", { textContent: title }),
    note && el("p", { textContent: note }),
    el("div", { className: "table-scroll" },
      el("table", { className: "stats-table" },
        el("thead", {}, el("tr", {}, ...headings.map((h) => el("th", { textContent: h, scope: "col" })))),
        el("tbody", {}, ...rows.map((cells) =>
          el("tr", {}, ...cells.map((cell) => (cell instanceof Node ? el("td", {}, cell) : el("td", { textContent: String(cell) }))))))))
  );
}

const tile = (label, value, detail) =>
  el("div", { className: "tile" },
    el("div", { className: "tile-label", textContent: label }),
    el("div", { className: "tile-value", textContent: value }),
    detail && el("div", { className: "tile-detail", textContent: detail }));

const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;

// One row per seller or buyer (and currency).
function partyTable(title, heading, records, kind) {
  const rows = groupBy(records, (d) => `${d[kind].name.trim().toLowerCase()}|${d.currency}`)
    .map((group) => ({ group, sum: summarize(group) }))
    .sort((a, b) => b.sum.invoiced - a.sum.invoiced)
    .map(({ group, sum }) => {
      const show = (units) => money(units, group[0].currency);
      return [
        group[0][kind].name || "(no name)", sum.count, show(sum.collected), show(sum.outstanding),
        show(sum.overdue), averageDays(sum.days),
      ];
    });
  return statsTable(title, [heading, "Invoices", "Paid", "Not paid", "Overdue", "Avg. time to pay"], rows);
}

const AGES = [
  ["Not yet due", (late) => late <= 0],
  ["1–30 days late", (late) => late >= 1 && late <= 30],
  ["31–60 days late", (late) => late >= 31 && late <= 60],
  ["More than 60 days late", (late) => late > 60],
];

function agingTable(records, currency) {
  const owed = records.filter((d) => d.status === "unpaid" && balanceUnits(d) > 0);
  const amounts = AGES.map(([, matches]) =>
    owed.filter((d) => matches(d.dueDate ? daysBetween(d.dueDate, isoDate()) : 0))
      .reduce((sum, d) => sum + balanceUnits(d), 0));
  const largest = Math.max(...amounts, 1);
  return statsTable(`How late unpaid money is (${currency})`, ["Age", "Amount", "Share"],
    AGES.map(([label], i) => {
      const bar = el("div", { className: "bar" });
      bar.style.width = `${(amounts[i] / largest) * 100}%`;
      bar.setAttribute("aria-hidden", "true");
      return [label, money(amounts[i], currency), el("div", { className: "bar-track" }, bar)];
    }));
}

function monthTable(records, currency) {
  const months = new Map();
  const add = (date, field, units) => {
    const key = date ? date.slice(0, 7) : "";
    if (!months.has(key)) months.set(key, { invoiced: 0, collected: 0 });
    months.get(key)[field] += units;
  };
  for (const doc of records) {
    const total = totals(doc).total;
    add(doc.date, "invoiced", total);
    let counted = 0;
    for (const receipt of doc.receipts ?? []) {
      const units = toUnits(toNumber(receipt.amount), currency);
      if (!receipt.fromId) add(receipt.date, "collected", units); // credit was counted when first received
      counted += units;
    }
    if (doc.status === "paid" && total > counted) add(paidOn(doc), "collected", total - counted);
    for (const refund of doc.refunds ?? []) add(refund.date, "collected", -toUnits(toNumber(refund.amount), currency));
  }
  const name = (key) => key
    ? new Date(`${key}-01T12:00`).toLocaleDateString(undefined, { month: "long", year: "numeric" })
    : "Date not recorded";
  const rows = [...months].sort(([a], [b]) => b.localeCompare(a)).slice(0, 12)
    .map(([key, m]) => [name(key), money(m.invoiced, currency), money(m.collected, currency)]);
  return statsTable(`By month (${currency})`, ["Month", "Invoiced", "Money received"], rows);
}

function itemTable(records, currency) {
  const lines = records.flatMap((d) => d.items).filter((i) => i.description.trim());
  const rows = groupBy(lines, (i) => i.description.trim().toLowerCase())
    .map((group) => ({
      name: group[0].description,
      quantity: group.reduce((sum, i) => sum + toNumber(i.quantity), 0),
      amount: group.reduce((sum, i) => sum + lineUnits(i, currency), 0),
    }))
    .sort((a, b) => b.amount - a.amount)
    .slice(0, 10)
    .map((i) => [i.name, Math.round(i.quantity * 100) / 100, money(i.amount, currency)]);
  return statsTable(`Top items and services (${currency})`, ["Item or service", "Quantity", "Amount"], rows,
    "Amounts are before discount and tax.");
}

function statsPage() {
  const period = el("select", {}, ...PERIODS.map(([value, label]) => el("option", { value, textContent: label })));
  period.value = statsPeriod;
  period.addEventListener("change", () => {
    statsPeriod = period.value;
    renderPage();
  });
  const filter = el("label", { className: "period" }, "Invoices dated", period);

  const inRange = library.invoices.filter(inPeriod);
  const sent = inRange.filter((d) => d.status === "unpaid" || d.status === "paid");
  const drafts = inRange.filter((d) => d.status === "draft").length;
  const cancelled = inRange.filter((d) => d.status === "cancelled").length;
  const counts = el("p", { textContent:
    `${plural(sent.length, "invoice")} counted. Drafts (${drafts}) and cancelled invoices (${cancelled}) are left out of the money figures.` });

  if (!sent.length) {
    return [filter, counts, exportButton(inRange), card(el("p", { textContent: "No unpaid or paid invoices in this period yet." }))];
  }

  // Money in different currencies is never added together.
  const sections = groupBy(sent, (d) => d.currency).flatMap((records) => {
    const { currency } = records[0];
    const sum = summarize(records);
    const show = (units) => money(units, currency);
    const undated = sum.paid - sum.days.length;
    return [
      el("h3", { className: "stats-currency", textContent: currency }),
      el("div", { className: "tiles" },
        tile("Invoiced", show(sum.invoiced), plural(sum.count, "invoice")),
        tile("Paid", show(sum.collected), `${plural(sum.paid, "invoice")} paid in full`),
        tile("Not paid", show(sum.outstanding), plural(sum.unpaid, "unpaid invoice")),
        tile("Overdue", show(sum.overdue), plural(sum.overdueCount, "invoice")),
        tile("Average time to pay", averageDays(sum.days),
          sum.days.length ? `Fastest ${Math.min(...sum.days)}, slowest ${Math.max(...sum.days)}` : "No payment dates to go on yet"),
        tile("Paid on time", sum.dated ? `${Math.round((sum.onTime / sum.dated) * 100)}%` : "—",
          sum.dated ? `${sum.onTime} of ${sum.dated} by the due date` : "No payment dates to go on yet"),
        sum.overpaid > 0 && tile("Overpaid", show(sum.overpaid), "waiting to be refunded or moved")),
      undated > 0 && el("p", { textContent: `${plural(undated, "paid invoice")} with no payment date. Add dates under Paid invoices.` }),
      partyTable(`By my business (${currency})`, "My Business", records, "seller"),
      partyTable(`By client (${currency})`, "Client", records, "buyer"),
      agingTable(records, currency),
      monthTable(records, currency),
      itemTable(records, currency),
    ];
  });

  return [filter, counts, exportButton(inRange), ...sections.filter(Boolean)];
}
