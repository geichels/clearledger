// Checks before sending, locking, duplicating, search, reminders, CSV export
// and help. Uses helpers from app.js, stats.js and credit.js.

// ---------- Checks ----------

// Amounts that would otherwise be quietly treated as zero or capped.
function amountErrors(doc) {
  const errors = [];
  doc.items.forEach((item, i) => {
    const name = item.description.trim() || `Item ${i + 1}`;
    if (Number(item.quantity) < 0) errors.push(`${name}: the quantity can't be negative.`);
    if (Number(item.price) < 0) errors.push(`${name}: the price can't be negative. Use Discount to take money off.`);
  });
  if (Number(doc.discount) < 0 || Number(doc.discount) > 100) errors.push("The discount must be between 0 and 100%.");
  if (Number(doc.tax) < 0) errors.push("The tax rate can't be negative.");
  return errors;
}

// Everything that must be fixed before an invoice is printed or emailed.
function problems(doc) {
  const list = [];
  if (!doc.seller.name.trim()) list.push("Enter your business name.");
  if (!doc.buyer.name.trim()) list.push("Enter the client's name.");
  if (!doc.items.some((i) => i.description.trim())) list.push("Add at least one item or service.");
  else if (doc.items.some((i) => !i.description.trim() && Number(i.price))) list.push("Give every priced item a name.");
  return [...list, ...amountErrors(doc)];
}

const problemText = (list) => `Please fix this first:\n\n• ${list.join("\n• ")}`;

// ---------- Dates ----------

const validDate = (value) => /^\d{4}-\d\d-\d\d$/.test(value) && value >= "1900";

// Days between the invoice date and the due date, if both make sense.
const termOf = (doc) =>
  validDate(doc.date) && validDate(doc.dueDate) && doc.dueDate >= doc.date ? daysBetween(doc.date, doc.dueDate) : null;

function dateAfter(iso, days) {
  const date = new Date(`${iso}T12:00`);
  date.setDate(date.getDate() + days);
  return date.toLocaleDateString("en-CA");
}

// ---------- Locking sent invoices ----------

let unlockedId = "";

const isLocked = () => ISSUED_STATUSES.includes(invoice.status) && unlockedId !== invoice.id;

function unlockInvoice() {
  if (!confirm(`Invoice ${invoice.number} is ${invoice.status} and your client may already have it. ` +
    "Changes will be saved to it. Unlock?")) return false;
  unlockedId = invoice.id;
  applyLock();
  return true;
}

function applyLock() {
  const locked = isLocked();
  const [details, ...others] = editor.querySelectorAll("fieldset");
  // The status box stays usable, so the first section is locked field by field.
  for (const field of details.querySelectorAll("[data-field]")) field.disabled = locked;
  for (const section of others) section.disabled = locked;

  const note = document.getElementById("lock-note");
  note.hidden = !ISSUED_STATUSES.includes(invoice.status);
  if (note.hidden) return;
  const button = el("button", { type: "button", textContent: locked ? "Unlock to edit" : "Lock again" });
  button.addEventListener("click", () => {
    if (locked) return unlockInvoice();
    unlockedId = "";
    applyLock();
  });
  note.replaceChildren(
    el("span", { textContent: locked
      ? `This invoice is ${invoice.status}, so it is locked.`
      : `Unlocked. Changes are being saved to this ${invoice.status} invoice.` }),
    button);
}

// ---------- Duplicate ----------

// A new, unsaved invoice with the same business, client and items, dated today.
function duplicateInvoice(source) {
  if (source !== invoice && !invoice.id && hasContent(invoice) &&
      !confirm("The invoice you are working on has not been saved and will be lost. Duplicate anyway?")) return;
  const { currency, seller, buyer, items, discount, tax, showPayments, payments, notes } = structuredClone(source);
  const blank = blankInvoice();
  const term = termOf(source) ?? Number(library.settings.dueDays);
  invoice = {
    ...blank, currency, seller, buyer, items, discount, tax, showPayments, notes,
    payments: { ...blank.payments, ...payments },
    number: nextNumber(source.number),
    date: isoDate(), dueDate: isoDate(term),
  };
  save();
  renderAll();
  show("invoice");
}

// ---------- Search ----------

let searchText = "";

const searchWords = (record) => [
  record.number, record.buyer.name, record.seller.name, record.po, formatDate(record.date), record.date,
  money(totals(record).total, record.currency), ...record.items.map((i) => i.description),
].join(" ").toLowerCase();

function filterList() {
  const rows = [...page.querySelectorAll("li[data-search]")];
  const words = searchText.toLowerCase().split(/\s+/).filter(Boolean);
  for (const row of rows) row.hidden = !words.every((word) => row.dataset.search.includes(word));
  const none = page.querySelector(".no-match");
  if (none) none.hidden = !rows.length || rows.some((row) => !row.hidden);
}

function searchBox() {
  const input = el("input", { type: "search", value: searchText, placeholder: "Number, client, item, amount or date" });
  input.addEventListener("input", () => {
    searchText = input.value;
    filterList();
  });
  return el("label", { className: "search" }, "Search these invoices", input);
}

// ---------- Notices ----------

let printedNumber = ""; // set after printing, until the question is answered
const BACKUP_DAYS = 7;

function notice(message, actions) {
  return el("div", { className: "notice" }, el("span", { textContent: message }),
    el("div", { className: "buttons" }, ...actions.map(([label, onClick, className = ""]) => {
      const button = el("button", { type: "button", textContent: label, className });
      button.addEventListener("click", onClick);
      return button;
    })));
}

const backupDue = () =>
  library.invoices.length > 0 &&
  !(library.backupSnooze > isoDate()) &&
  (!library.lastBackup || library.lastBackup <= isoDate(-BACKUP_DAYS));

function renderNotices() {
  const notices = [];
  if (printedNumber === invoice.number && !ISSUED_STATUSES.includes(invoice.status)) {
    notices.push(notice(`Did you print or save invoice ${invoice.number}? Mark it as unpaid to track it.`, [
      ["Yes, mark it unpaid", () => { printedNumber = ""; setStatus("unpaid"); renderNotices(); }, "primary"],
      ["No", () => { printedNumber = ""; renderNotices(); }],
    ]));
  }
  if (backupDue()) {
    notices.push(notice(
      `${library.lastBackup ? `Your last backup was ${formatDate(library.lastBackup)}.` : "You have not made a backup yet."} ` +
      `Your records are saved only ${savedWhere}.`, [
        ["Back up now", backUp, "primary"],
        ["Remind me in 3 days", () => { library.backupSnooze = isoDate(3); saveLibrary(); renderNotices(); }],
      ]));
  }
  if (!library.helpSeen && !library.invoices.length && view === "invoice") {
    const seen = () => { library.helpSeen = true; saveLibrary(); };
    notices.push(notice("New to ClearLedger? See how to make your first invoice.", [
      ["Show me how", () => { seen(); show("help"); }, "primary"],
      ["Dismiss", () => { seen(); renderNotices(); }],
    ]));
  }
  document.getElementById("notices").replaceChildren(...notices);
}

// Desktop app only: shows where the records are.
function dataFolderCard() {
  const open = el("button", { type: "button", textContent: "Open folder" });
  open.addEventListener("click", () => desktop.openFolder());
  return card(
    el("p", { textContent: `Your records are saved in ${desktop.folder()}. A copy from each day you use ClearLedger is kept in its Backups folder.` }),
    el("div", { className: "buttons" }, open));
}

// ---------- CSV export ----------

function csvCell(value) {
  let text = String(value ?? "");
  // Stops a spreadsheet from running a name such as "=1+1" as a formula.
  if (typeof value === "string" && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function invoicesCsv(records) {
  const heading = ["Number", "Status", "Invoice date", "Due date", "Sent date", "Paid date", "Business", "Business tax ID",
    "Client", "Client email", "PO number", "Currency", "Subtotal", "Discount", "Tax", "Total",
    "Money received", "Credit applied", "Balance due", "Refunded"];
  const rows = [...records]
    .sort((a, b) => a.date.localeCompare(b.date) || a.number.localeCompare(b.number, undefined, { numeric: true }))
    .map((doc) => {
      const per = unitsPer(doc.currency);
      const amount = (units) => Number((units / per).toFixed(String(per).length - 1));
      const { subtotal, discount, tax, total } = totals(doc);
      const credit = (doc.receipts ?? []).filter((r) => r.fromId)
        .reduce((sum, r) => sum + toUnits(toNumber(r.amount), doc.currency), 0);
      // An invoice marked paid by hand has no payment listed for it.
      const settled = doc.status === "paid" ? Math.max(total, receivedUnits(doc)) : receivedUnits(doc);
      const balance = doc.status === "unpaid" || doc.status === "draft" ? Math.max(0, total - settled) : 0;
      return [doc.number, STATUS[doc.status], doc.date, doc.dueDate, doc.sent, doc.status === "paid" ? paidOn(doc) : "",
        doc.seller.name, doc.seller.taxId ?? "", doc.buyer.name, doc.buyer.email ?? "", doc.po ?? "", doc.currency,
        amount(subtotal), amount(discount), amount(tax), amount(total),
        amount(settled - credit), amount(credit), amount(balance), amount(refundedUnits(doc))];
    });
  // The leading mark tells Excel the file is UTF-8.
  return `﻿${[heading, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n")}\r\n`;
}

function exportButton(records) {
  const button = el("button", { type: "button", textContent: "Export for bookkeeper (CSV)" });
  button.disabled = !records.length;
  button.addEventListener("click", () =>
    download(`clearledger-invoices-${isoDate()}.csv`, invoicesCsv(records), "text/csv;charset=utf-8"));
  return el("div", { className: "buttons export" }, button);
}

// ---------- Help ----------

const HELP = [
  ["1. Add your business", "Under My Business in the menu, or type straight into the invoice form. Add a tax ID and a logo if you need them."],
  ["2. Add your client", "Type the client's details on the invoice, or add them under Clients. You only need to do this once."],
  ["3. List what you sold", "Give each item a name, quantity and price. Set the tax rate, and untick “Charge tax” on anything that is not taxable."],
  ["4. Send it", "Use Print / Save as PDF, or Email to client. Afterwards, confirm that you printed or sent it so it is tracked as unpaid."],
  ["5. Record payment", "Under Unpaid invoices, click Record payment or Mark paid. For repeat billing, click Duplicate on an old invoice."],
  ["Keep your records safe", desktop
    ? "Records are saved in a file in Documents\\ClearLedger, with a copy for each day. Now and then, use Backup and keep that file on another drive."
    : "Everything is saved only in this browser. Use Backup regularly and keep the file somewhere else."],
];

const helpPage = () => [card(...HELP.flatMap(([title, body]) => [
  el("h3", { textContent: title }),
  el("p", { textContent: body }),
]))];
