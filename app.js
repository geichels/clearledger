const STORAGE_KEY = "invoice-creator-draft";
const LIBRARY_KEY = "invoice-creator-library";

const PAYMENT_METHODS = [
  { key: "bank", label: "Bank transfer", hint: "Bank name, account name, account number, routing number" },
  { key: "paypal", label: "PayPal", hint: "PayPal email or PayPal.me link" },
  { key: "card", label: "Credit / debit card", hint: "Payment link or instructions" },
  { key: "check", label: "Check", hint: "Who to make it payable to and where to mail it" },
  { key: "cash", label: "Cash", hint: "When and where to pay" },
  { key: "other", label: "Other", hint: "Venmo, Zelle, Cash App, etc." },
];

// ---------- Currencies ----------

const COMMON_CURRENCIES = ["USD", "EUR", "GBP", "CAD", "AUD"];
// Every currency the browser knows about.
const CURRENCIES = Intl.supportedValuesOf?.("currency") ?? COMMON_CURRENCIES;

function fillCurrencies() {
  const names = new Intl.DisplayNames("en", { type: "currency" });
  const option = (code) => new Option(`${names.of(code)} (${code})`, code);
  const group = (label, codes) => {
    const node = Object.assign(document.createElement("optgroup"), { label });
    node.append(...codes.map(option));
    return node;
  };
  const others = CURRENCIES.filter((code) => !COMMON_CURRENCIES.includes(code))
    .sort((a, b) => names.of(a).localeCompare(names.of(b)));
  document.querySelector('[data-field="currency"]').replaceChildren(
    group("Common", COMMON_CURRENCIES),
    group("All currencies", others)
  );
}
fillCurrencies();

// ---------- Phone numbers ----------

// (608) 555-1234. Anything else (+44..., extensions, more than 10 digits) is left as typed.
function formatPhone(value) {
  const digits = value.replace(/\D/g, "");
  if (!/^[\d\s().-]*$/.test(value) || digits.length > 10 || digits.startsWith("1")) return value;
  // Punctuation appears only once a digit follows it, so Backspace never gets stuck.
  if (digits.length <= 3) return digits;
  if (digits.length <= 6) return `(${digits.slice(0, 3)}) ${digits.slice(3)}`;
  return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
}

// Reformats while typing and keeps the cursor after the same digit.
function formatPhoneInput(input) {
  const formatted = formatPhone(input.value);
  if (formatted === input.value) return;
  let digitsBefore = input.value.slice(0, input.selectionStart).replace(/\D/g, "").length;
  let caret = 0;
  while (digitsBefore > 0 && caret < formatted.length) {
    if (/\d/.test(formatted[caret++])) digitsBefore--;
  }
  input.value = formatted;
  input.setSelectionRange(caret, caret);
}

// ---------- State ----------

function isoDate(daysFromToday = 0) {
  const d = new Date();
  d.setDate(d.getDate() + daysFromToday);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const blankParty = () => ({ name: "", address: "", email: "", phone: "", logo: "", taxId: "" });
const blankItem = () => ({ description: "", quantity: "1", price: "", noTax: "" });

function blankInvoice() {
  return {
    number: "INV-0001",
    currency: "USD",
    date: isoDate(),
    dueDate: isoDate(30),
    po: "", // the client's purchase order number
    seller: blankParty(),
    buyer: blankParty(),
    items: [blankItem()],
    discount: "",
    tax: "",
    showPayments: false,
    payments: Object.fromEntries(PAYMENT_METHODS.map((m) => [m.key, { enabled: false, details: "" }])),
    notes: "",
    id: "", // set once the invoice is saved
    status: "", // "draft", "unpaid", "paid" or "cancelled" once saved
    sent: "", // date it was sent to the buyer
    receipts: [], // part payments received: { date, amount }
    paidDate: "", // when it was paid in full
    receiptSent: "", // when the paid-in-full email was sent
    overpay: "", // what to do with extra money: "carry" or "refund"
    refunds: [], // extra money paid back: { date, amount }
  };
}

function loadInvoice() {
  const blank = blankInvoice();
  try {
    const saved = JSON.parse(store.getItem(STORAGE_KEY));
    if (!saved) return blank;
    return upgrade({
      ...blank,
      ...saved,
      seller: { ...blank.seller, ...saved.seller },
      buyer: { ...blank.buyer, ...saved.buyer },
      payments: { ...blank.payments, ...saved.payments },
      items: saved.items?.length ? saved.items : blank.items,
    });
  } catch {
    return blank; // unreadable draft or storage unavailable
  }
}

// Earlier versions only had drafts, identified by "draftId".
function upgrade(doc) {
  const { draftId, ...rest } = doc;
  const id = rest.id || draftId || "";
  return { ...rest, id, status: id ? rest.status || "draft" : "" };
}

let invoice = loadInvoice();

function save() {
  try {
    store.setItem(STORAGE_KEY, JSON.stringify(invoice));
  } catch {
    // The app still works without saving.
  }
}

// ---------- Saved library (reused across invoices) ----------

// Parties are identified by name, items by description (ignoring case).
const KINDS = {
  seller: { list: "sellers", one: "business", many: "businesses", id: "name", fields: ["name", "address", "email", "phone", "logo", "taxId"] },
  buyer: { list: "buyers", one: "client", many: "clients", id: "name", fields: ["name", "address", "email", "phone"] },
  item: { list: "items", one: "item", many: "items", id: "description", fields: ["description", "price", "noTax"] },
};

function loadLibrary() {
  const empty = { sellers: [], buyers: [], items: [], invoices: [], issued: null, paymentOptions: null, logos: null, settings: null };
  try {
    const { drafts, ...saved } = JSON.parse(store.getItem(LIBRARY_KEY)) || {};
    return { ...empty, ...saved, invoices: (saved.invoices || drafts || []).map(upgrade) };
  } catch {
    return empty;
  }
}

const library = loadLibrary();

// Numbers saved before formatting was added get it too.
function formatSavedPhones() {
  for (const party of [...library.sellers, ...library.buyers]) party.phone = formatPhone(party.phone || "");
}
formatSavedPhones();
for (const seller of library.sellers) seller.logo ||= "";

// ---------- Saved logos ----------

function addLogo(data, name) {
  if (!data || library.logos.some((logo) => logo.data === data)) return;
  library.logos.push({ name: name || `Logo ${library.logos.length + 1}`, data });
}

// Logos already used by sellers or invoices belong in the collection too.
function collectLogos() {
  for (const seller of [invoice.seller, ...library.sellers]) addLogo(seller.logo, seller.name);
  for (const record of library.invoices) addLogo(record.seller.logo, record.seller.name);
}
if (!Array.isArray(library.logos)) {
  library.logos = [];
  collectLogos();
}

// ---------- Saved payment options ----------

// Several can be saved for each method. The first one for a method is its default.
const savedOptions = (method) => library.paymentOptions.filter((o) => o.method === method);
const defaultDetails = (method) => savedOptions(method)[0]?.details ?? "";
const findOption = (method, details) => savedOptions(method).find((o) => o.details.trim() === details.trim());

function saveOption(method, details, name = "") {
  if (!details.trim() || findOption(method, details)) return;
  library.paymentOptions.push({ method, name, details });
  saveLibrary();
}

// Earlier versions kept one set of details per method.
if (!Array.isArray(library.paymentOptions)) {
  library.paymentOptions = [];
  for (const { key } of PAYMENT_METHODS) {
    saveOption(key, library.payments?.[key] ?? "");
    saveOption(key, invoice.payments[key]?.details ?? "");
  }
}
delete library.payments;

// ---------- Settings ----------

function cleanSettings(data) {
  const currency = CURRENCIES.includes(data?.currency) ? data.currency : "USD";
  const days = Number(data?.dueDays);
  return {
    currency, // your home currency, used for new invoices
    dueDays: data?.dueDays !== "" && days >= 0 && days <= 3650 ? String(Math.round(days)) : "30",
    tax: String(data?.tax ?? ""),
    notes: String(data?.notes ?? ""),
    showPayments: data?.showPayments === true,
  };
}
library.settings = cleanSettings(library.settings ?? { currency: invoice.currency, showPayments: invoice.showPayments });

function applyDefaults(doc) {
  const { currency, dueDays, tax, notes, showPayments } = library.settings;
  const due = new Date(`${doc.date || isoDate()}T12:00`);
  due.setDate(due.getDate() + Number(dueDays));
  Object.assign(doc, { currency, tax, notes, showPayments, dueDate: due.toLocaleDateString("en-CA") });
}

// ---------- Invoice numbers ----------

const splitNumber = (number) => number.match(/^(.*?)(\d+)$/); // [all, prefix, digits]

// Saved data from before numbers were tracked: everything below the current one was used.
if (!Array.isArray(library.issued)) {
  const parts = splitNumber(invoice.number);
  const previous = parts ? Number(parts[2]) - 1 : 0;
  library.issued = previous > 0 ? [parts[1] + String(previous).padStart(parts[2].length, "0")] : [];
}

function markIssued(number) {
  if (library.issued.includes(number)) return;
  library.issued.push(number);
  saveLibrary();
}

// One past the highest number that has been issued or belongs to a saved invoice.
function nextNumber(current) {
  const parts = splitNumber(current);
  if (!parts) return current;
  const used = [...library.issued, ...library.invoices.map((d) => d.number)]
    .map(splitNumber)
    .filter((p) => p && p[1] === parts[1]);
  if (!used.length) return current;
  const highest = used.reduce((a, b) => (Number(b[2]) > Number(a[2]) ? b : a));
  return parts[1] + String(Number(highest[2]) + 1).padStart(highest[2].length, "0");
}

// ---------- Saved invoices ----------

const STATUS = { draft: "Draft", unpaid: "Unpaid", paid: "Paid", cancelled: "Cancelled" };
// Invoices that have gone to a buyer, so they should not change by accident.
const ISSUED_STATUSES = ["unpaid", "paid", "cancelled"];

const receivedUnits = (doc) =>
  (doc.receipts ?? []).reduce((sum, r) => sum + toUnits(toNumber(r.amount), doc.currency), 0);
const balanceUnits = (doc) => Math.max(0, totals(doc).total - receivedUnits(doc));

const numberHolder = (number) =>
  library.invoices.find((d) => d.id !== invoice.id && d.number.trim() === number.trim());

const hasContent = (doc) =>
  Boolean(doc.buyer.name.trim() || (doc.notes.trim() && doc.notes !== library.settings.notes) || doc.items.some((i) => i.description.trim() || i.price));

// Once an invoice is saved, later edits are kept in its saved copy too.
function syncRecord() {
  if (!invoice.id) return;
  const index = library.invoices.findIndex((d) => d.id === invoice.id);
  if (index < 0) Object.assign(invoice, { id: "", status: "" });
  else library.invoices[index] = structuredClone(invoice);
  saveLibrary();
}

// Saves the current invoice (if needed) under the given status.
function setStatus(status) {
  if (!invoice.id && numberHolder(invoice.number)) {
    alert(`Another saved invoice already has number ${invoice.number}. Change the invoice number first.`);
    return refresh();
  }
  if (!mayLeavePaid(invoice, status)) return refresh();
  if (status !== "draft" && status !== "cancelled" && amountErrors(invoice).length) {
    alert(problemText(amountErrors(invoice)));
    return refresh();
  }
  unlockedId = "";
  if (status !== "draft") rememberAll();
  if (!invoice.id) {
    invoice.id = String(Date.now());
    library.invoices.push(structuredClone(invoice));
  }
  invoice.paidDate = status === "paid" ? invoice.paidDate || isoDate() : "";
  if (status !== "paid") invoice.receiptSent = "";
  invoice.receipts = receiptsFor(invoice.receipts, status);
  invoice.status = status;
  syncRecord();
  if (status !== "draft") markIssued(invoice.number);
  const record = status === "unpaid" && library.invoices.find((d) => d.id === invoice.id);
  if (record) applyCredits(record);
  save();
  refresh();
  renderPreview(); // shows the paid date or cancelled stamp
  if (status === "paid") offerReceipt(invoice.id);
}

// Changes a saved invoice from a list, keeping the open copy in step.
function updateRecord(record, changes) {
  if (changes.status) {
    if (!mayLeavePaid(record, changes.status)) return;
    unlockedId = "";
    changes = { ...changes, receipts: receiptsFor(changes.receipts ?? record.receipts, changes.status) };
    const paidDate = changes.status === "paid" ? changes.paidDate || record.paidDate || isoDate() : "";
    changes = { ...changes, paidDate };
    if (changes.status !== "paid") changes.receiptSent = "";
  }
  Object.assign(record, changes);
  if (record.id === invoice.id) Object.assign(invoice, structuredClone(changes));
  if (record.status !== "draft") markIssued(record.number);
  saveLibrary();
  save();
  refresh();
  renderPreview();
  renderPage();
  if (changes.status === "unpaid") applyCredits(record); // credit waiting for this buyer
  if (changes.status === "paid") offerReceipt(record.id);
}

function recordPayment(record, amount, date) {
  const units = toUnits(toNumber(amount), record.currency);
  if (units <= 0) return alert("Enter an amount above zero.");
  const show = (value) => money(value, record.currency);
  const alreadyPaid = record.status === "paid";
  const owed = alreadyPaid ? 0 : balanceUnits(record);
  const extra = units - owed;
  if (extra > 0 && !confirm(alreadyPaid
    ? `Invoice ${record.number} is already paid. Record ${show(units)} more and show it as overpaid?`
    : `That is ${show(extra)} more than the balance. Record it and show the invoice as overpaid?`)) return;

  const receipts = alreadyPaid ? settledReceipts(record) : [...(record.receipts ?? [])];
  receipts.push({ date, amount: String(toNumber(amount)) });
  updateRecord(record, !alreadyPaid && extra >= 0
    ? { receipts, status: "paid", paidDate: receipts.map((r) => r.date).sort().at(-1) }
    : { receipts });
  if (extra > 0) {
    alert(`Invoice ${record.number} is overpaid by ${show(excessUnits(record))}. Under Paid invoices, choose Move to next invoice or Needs refund.`);
  }
}

function undoPayment(record) {
  const last = record.receipts.at(-1);
  const units = toUnits(toNumber(last.amount), record.currency);
  const shown = money(units, record.currency);
  const what = last.fromId ? `credit from ${last.from}` : `payment from ${formatDate(last.date)}`;
  const receipts = record.receipts.slice(0, -1);
  const short = receivedUnits({ ...record, receipts }) < totals(record).total;
  if (record.status === "paid") {
    const extraLeft = Math.max(0, receivedUnits(record) - units - totals(record).total);
    if (creditUsed(record) + refundedUnits(record) > extraLeft) {
      return alert("That money has already been refunded or moved to another invoice. Undo that first.");
    }
  }
  if (!confirm(`Remove the ${shown} ${what}?`)) return;
  updateRecord(record, record.status === "paid" && short ? { receipts, status: "unpaid" } : { receipts });
}

function openRecord(record) {
  if (record.id === invoice.id) return show("invoice");
  if (!invoice.id && hasContent(invoice) &&
      !confirm("The invoice you are working on has not been saved and will be lost. Open this one anyway?")) return;
  invoice = { ...blankInvoice(), ...structuredClone(record) };
  invoice.payments = { ...blankInvoice().payments, ...invoice.payments };
  unlockedId = "";
  // A draft picks up payment details entered since it was saved.
  if (invoice.status === "draft") {
    for (const { key } of PAYMENT_METHODS) invoice.payments[key].details ||= defaultDetails(key);
  }
  save();
  renderAll();
  show("invoice");
}

function deleteRecord(record) {
  if (!confirm(`Delete ${STATUS[record.status].toLowerCase()} invoice ${record.number}? This cannot be undone.`)) return;
  library.invoices.splice(library.invoices.indexOf(record), 1);
  if (record.id === invoice.id) Object.assign(invoice, { id: "", status: "" });
  saveLibrary();
  save();
  refresh();
  renderPage();
}

// ---------- Backup and restore ----------

const text = (value) => (typeof value === "string" || typeof value === "number" ? String(value) : "");
const list = (value) => (Array.isArray(value) ? value : []);
const pick = (value, keys) => Object.fromEntries(keys.map((k) => [k, text(value?.[k])]));
const image = (value) => (text(value).startsWith("data:image/") ? value : "");
const cleanSeller = (value) => ({ ...pick(value, KINDS.seller.fields), logo: image(value?.logo) });

// A backup file can contain anything, so rebuild each record field by field.
function cleanInvoice(data) {
  const blank = blankInvoice();
  const items = list(data?.items).map((i) => pick(i, ["description", "quantity", "price", "noTax"]));
  return {
    ...pick(data, ["number", "date", "dueDate", "po", "discount", "tax", "notes"]),
    id: text(data?.id || data?.draftId),
    sent: text(data?.sent),
    paidDate: text(data?.paidDate),
    receiptSent: text(data?.receiptSent),
    receipts: list(data?.receipts).map((r) => pick(r, ["date", "amount", "from", "fromId"])),
    overpay: ["carry", "refund"].includes(data?.overpay) ? data.overpay : "",
    refunds: list(data?.refunds).map((r) => pick(r, ["date", "amount"])),
    status: Object.hasOwn(STATUS, data?.status) ? data.status : data?.id || data?.draftId ? "draft" : "",
    currency: CURRENCIES.includes(data?.currency) ? data.currency : blank.currency,
    seller: cleanSeller(data?.seller),
    buyer: pick(data?.buyer, KINDS.buyer.fields),
    items: items.length ? items : blank.items,
    showPayments: data?.showPayments === true,
    payments: Object.fromEntries(PAYMENT_METHODS.map(({ key }) => [
      key,
      { enabled: data?.payments?.[key]?.enabled === true, details: text(data?.payments?.[key]?.details) },
    ])),
  };
}

function backUp() {
  library.lastBackup = isoDate();
  saveLibrary();
  const data = { app: "invoice-creator", version: 2, current: invoice, library };
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
  el("a", { href: url, download: `invoice-backup-${isoDate()}.json` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  renderNotices();
  renderPage();
}

async function restore(file) {
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch {
    data = null;
  }
  if (data?.app !== "invoice-creator" || !data.library || !data.current) {
    alert("That file is not a ClearLedger backup. Nothing was changed.");
    return;
  }
  if (!confirm(`Restore this backup? It replaces everything saved ${savedWhere}, including the invoice you are working on.`)) return;
  for (const kind of ["seller", "buyer", "item"]) {
    const { list: name, fields } = KINDS[kind];
    library[name] = list(data.library[name]).map((r) => (kind === "seller" ? cleanSeller(r) : pick(r, fields))).filter((r) => idOf(kind, r));
  }
  library.invoices = list(data.library.invoices || data.library.drafts).map(cleanInvoice).filter((d) => d.id);
  library.issued = list(data.library.issued).map(text).filter(Boolean);
  invoice = cleanInvoice(data.current);
  formatSavedPhones();
  library.paymentOptions = list(data.library.paymentOptions)
    .map((o) => pick(o, ["method", "name", "details"]))
    .filter((o) => PAYMENT_METHODS.some((m) => m.key === o.method) && o.details.trim());
  if (!data.library.paymentOptions) {
    for (const { key } of PAYMENT_METHODS) {
      saveOption(key, text(data.library.payments?.[key]));
      saveOption(key, invoice.payments[key].details);
    }
  }
  library.logos = list(data.library.logos)
    .map((logo) => ({ name: text(logo?.name), data: image(logo?.data) }))
    .filter((logo) => logo.data);
  collectLogos();
  library.lastBackup = isoDate(); // it has just come from a file
  library.settings = cleanSettings(data.library.settings ?? { currency: invoice.currency });
  saveLibrary();
  save();
  renderAll();
  renderPage();
  alert("Backup restored.");
}

function saveLibrary() {
  try {
    store.setItem(LIBRARY_KEY, JSON.stringify(library));
  } catch {
    alert("This could not be saved. It will be lost when you close ClearLedger.");
  }
}

const idOf = (kind, record) => record[KINDS[kind].id].trim().toLowerCase();
const findSaved = (kind, record) => library[KINDS[kind].list].find((s) => idOf(kind, s) === idOf(kind, record));
const sameAs = (kind, a, b) => KINDS[kind].fields.every((f) => (a[f] || "") === (b[f] || ""));

function remember(kind, record) {
  if (!idOf(kind, record)) return;
  const copy = Object.fromEntries(KINDS[kind].fields.map((f) => [f, record[f] ?? ""]));
  const list = library[KINDS[kind].list];
  const existing = findSaved(kind, record);
  if (existing) Object.assign(existing, copy);
  else list.push(copy);
  list.sort((a, b) => idOf(kind, a).localeCompare(idOf(kind, b)));
  saveLibrary();
}

function forget(kind, record) {
  const list = library[KINDS[kind].list];
  list.splice(list.indexOf(findSaved(kind, record)), 1);
  saveLibrary();
}

// Adds anything new on the invoice to the saved lists. Existing entries are only
// changed by their Edit or Update buttons.
function rememberAll() {
  if (ISSUED_STATUSES.includes(invoice.status)) return; // already recorded when it went out
  const add = (kind, record) => findSaved(kind, record) || remember(kind, record);
  add("seller", invoice.seller);
  add("buyer", invoice.buyer);
  invoice.items.forEach((item) => add("item", item));
  for (const { key } of PAYMENT_METHODS) {
    const { enabled, details } = invoice.payments[key];
    if (invoice.showPayments && enabled) saveOption(key, details);
  }
  renderPaymentEditor();
  renderLibrary();
}

// ---------- Money ----------

const toNumber = (value) => Math.max(0, Number(value) || 0);

// Totals are kept in whole minor units (cents, etc.) so they always add up exactly.
const unitsPer = (currency) =>
  10 ** new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits;
const toUnits = (amount, currency = invoice.currency) => Math.round(amount * unitsPer(currency));
const lineUnits = (item, currency = invoice.currency) =>
  Math.round(toNumber(item.quantity) * toUnits(toNumber(item.price), currency)); // shown price × qty

function totals(doc = invoice) {
  const subtotal = doc.items.reduce((sum, item) => sum + lineUnits(item, doc.currency), 0);
  const discount = Math.round((subtotal * Math.min(100, toNumber(doc.discount))) / 100);
  const taxable = doc.items.reduce((sum, item) => sum + (item.noTax ? 0 : lineUnits(item, doc.currency)), 0);
  const taxed = subtotal ? ((subtotal - discount) * taxable) / subtotal : 0;
  const tax = Math.round((taxed * toNumber(doc.tax)) / 100);
  return { subtotal, discount, tax, total: subtotal - discount + tax };
}

const money = (units, currency = invoice.currency) =>
  new Intl.NumberFormat(undefined, { style: "currency", currency }).format(units / unitsPer(currency));

const itemLabel = (doc, item) => item.description + (item.noTax && toNumber(doc.tax) ? " (no tax)" : "");

// ---------- DOM helpers ----------

// User text is only ever added as text nodes, never parsed as HTML.
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(Boolean));
  return node;
}

// ---------- Editor ----------

const editor = document.getElementById("editor");
const itemsBox = document.getElementById("items");
const paymentsBox = document.getElementById("payments");
const preview = document.getElementById("preview");

function getPath(path) {
  return path.split(".").reduce((obj, key) => obj[key], invoice);
}

function setPath(path, value) {
  const keys = path.split(".");
  const last = keys.pop();
  keys.reduce((obj, key) => obj[key], invoice)[last] = value;
}

let lastTerm = null; // days until due, kept while the invoice date is being typed

function fillFields() {
  lastTerm = termOf(invoice);
  for (const input of editor.querySelectorAll("[data-field]")) {
    if (input.type === "tel") setPath(input.dataset.field, formatPhone(getPath(input.dataset.field) || ""));
    const value = getPath(input.dataset.field);
    if (input.type === "checkbox") input.checked = value;
    else input.value = value ?? "";
  }
}

function itemInput(item, key, label, props) {
  const input = el(props.rows ? "textarea" : "input", props);
  input.value = item[key];
  input.addEventListener("input", () => {
    item[key] = input.value;
    update();
  });
  return el("label", { className: `item-${key}` }, label, input);
}

function setSaveButton(button, kind, record, noun) {
  const saved = findSaved(kind, record);
  const unchanged = saved && sameAs(kind, saved, record);
  button.textContent = unchanged ? "Saved ✓" : saved ? `Update saved ${noun}` : `Save ${noun}`;
  button.disabled = unchanged || !idOf(kind, record);
}

function fillSelect(select, placeholder, labels) {
  select.replaceChildren(
    el("option", { value: "", textContent: placeholder }),
    ...labels.map((label, i) => el("option", { value: String(i), textContent: label }))
  );
}

// ---------- Logo ----------

// Shrinks the picture so it fits comfortably in browser storage.
function readLogo(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = reject;
    reader.onload = () => {
      const picture = new Image();
      picture.onerror = reject;
      picture.onload = () => {
        const { naturalWidth: width, naturalHeight: height } = picture;
        if (!width || !height) return reject(new Error("no size"));
        const scale = Math.min(1, 400 / width, 200 / height);
        const canvas = el("canvas", { width: Math.round(width * scale) || 1, height: Math.round(height * scale) || 1 });
        canvas.getContext("2d").drawImage(picture, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/png"));
      };
      picture.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

async function uploadLogos(input) {
  const failed = [];
  for (const file of input.files) {
    try {
      addLogo(await readLogo(file), file.name.replace(/\.[^.]+$/, ""));
    } catch {
      failed.push(file.name);
    }
  }
  input.value = "";
  if (failed.length) alert(`Could not read: ${failed.join(", ")}. Try a PNG or JPG file.`);
  saveLibrary();
}

function setLogo(data) {
  invoice.seller.logo = data;
  update();
}

function deleteLogo(logo) {
  if (!confirm(`Delete the logo "${logo.name}"? Invoices and businesses already using it keep it.`)) return;
  library.logos.splice(library.logos.indexOf(logo), 1);
  saveLibrary();
  refresh();
  renderPage();
}

function renderLogoButton() {
  document.getElementById("logo-remove").hidden = !invoice.seller.logo;
}

// ---------- Clearing sections ----------

const CLEAR = {
  seller: ["Clear your business details and logo?", () => (invoice.seller = blankParty())],
  buyer: ["Clear the client details?", () => (invoice.buyer = blankParty())],
  items: ["Clear all items, the discount and the tax?", () => Object.assign(invoice, { items: [blankItem()], discount: "", tax: "" })],
  payments: [
    "Clear the payment options on this invoice? Your saved payment details are kept.",
    () => Object.assign(invoice, { showPayments: false, payments: blankInvoice().payments }),
  ],
  notes: ["Clear the notes?", () => (invoice.notes = "")],
};

function clearSection(name) {
  const [question, reset] = CLEAR[name];
  if (!confirm(question)) return;
  reset();
  syncRecord();
  save();
  renderAll();
}

// Keeps the dropdowns and Save buttons in step with what is typed.
function renderLibrary() {
  for (const kind of ["seller", "buyer"]) {
    const list = library[KINDS[kind].list];
    const saved = findSaved(kind, invoice[kind]);
    const select = document.getElementById(`${kind}-select`);
    fillSelect(select, list.length ? `Choose a saved ${KINDS[kind].one}…` : "None saved yet", list.map((p) => p.name));
    select.value = saved ? String(list.indexOf(saved)) : "";
    select.disabled = !list.length;
    setSaveButton(document.getElementById(`${kind}-save`), kind, invoice[kind], KINDS[kind].one);
  }

  [...itemsBox.children].forEach((row, i) => {
    const item = invoice.items[i];
    setSaveButton(row.querySelector(".save-item"), "item", item, "item");
    const math = row.querySelector(".item-math");
    const negative = Number(item.quantity) < 0 || Number(item.price) < 0;
    math.classList.toggle("error", negative);
    math.textContent = negative
      ? "Quantity and price can't be negative. To take money off, use Discount."
      : `Amount: ${toNumber(item.quantity)} × ${money(toUnits(toNumber(item.price)))} = ${money(lineUnits(item))}`;
  });

  const itemSelect = document.getElementById("item-select");
  fillSelect(itemSelect, "Add a saved item…", library.items.map((item) => item.description + priceLabel(item)));
  itemSelect.hidden = !library.items.length;

  renderLogoButton();

  const draftButton = document.getElementById("save-draft");
  draftButton.textContent = invoice.id ? `Saved as ${STATUS[invoice.status].toLowerCase()} ✓` : "Save draft";
  draftButton.disabled = Boolean(invoice.id);

  const status = document.getElementById("status");
  status.value = invoice.status;
  status.options[0].hidden = Boolean(invoice.id);

  const warning = document.getElementById("number-warning");
  warning.hidden = !numberHolder(invoice.number);
  warning.textContent = `${invoice.number} belongs to another saved invoice.`;

  const due = document.getElementById("due-warning");
  due.hidden = !(validDate(invoice.date) && validDate(invoice.dueDate) && invoice.dueDate < invoice.date);
  due.textContent = "The due date is before the invoice date.";

  const rateErrors = document.getElementById("amount-warning");
  const messages = amountErrors({ ...invoice, items: [] });
  rateErrors.hidden = !messages.length;
  rateErrors.textContent = messages.join(" ");

  document.getElementById("duplicate").hidden = !invoice.id;
  applyLock();
  renderNotices();
  renderMenu();
}

const priceLabel = (item) => (item.price === "" ? "" : ` — ${money(toUnits(toNumber(item.price)))}`);

// ---------- Side menu and pages ----------

const VIEWS = [
  ["invoice", "Current invoice"],
  ["draft", "Draft invoices"],
  ["unpaid", "Unpaid invoices"],
  ["paid", "Paid invoices"],
  ["cancelled", "Cancelled invoices"],
  ["statistics", "Financial Overview"],
  ["items", "Items and services"],
  ["buyers", "Clients"],
  ["sellers", "My Business"],
  ["logos", "Logos"],
  ["payments", "Payment details"],
  ["settings", "Settings"],
  ["backup", "Backup"],
  ["help", "Help"],
];

const menu = document.getElementById("menu");
const page = document.getElementById("page");
let view = "invoice";

function renderMenu() {
  const counts = {
    draft: 0, unpaid: 0, paid: 0, cancelled: 0,
    items: library.items.length, buyers: library.buyers.length, sellers: library.sellers.length,
    logos: library.logos.length, payments: library.paymentOptions.length,
  };
  for (const record of library.invoices) counts[record.status]++;
  menu.replaceChildren(
    ...VIEWS.map(([key, label]) => {
      const button = el("button", { type: "button" }, el("span", { textContent: label }),
        key in counts && el("span", { className: "count", textContent: String(counts[key]) }));
      if (key === view) button.setAttribute("aria-current", "page");
      button.addEventListener("click", () => show(key));
      return button;
    })
  );
}

function show(name) {
  if (name !== view) searchText = "";
  view = name;
  page.hidden = name === "invoice";
  document.body.classList.toggle("showing-page", name !== "invoice");
  renderMenu();
  renderPage();
  renderNotices();
  window.scrollTo(0, 0);
}

function entry(title, lines, actions, picture) {
  return el(
    "li",
    {},
    picture && el("img", { className: "entry-logo", src: picture, alt: "" }),
    el("div", { className: "entry-text" }, el("strong", { textContent: title }),
      ...lines.map((line) => line && el("div", { textContent: line }))),
    el("div", { className: "buttons" }, ...actions.map(([label, onClick]) => {
      const button = el("button", { type: "button", textContent: label });
      button.setAttribute("aria-label", `${label}: ${title}`);
      button.addEventListener("click", onClick);
      return button;
    }))
  );
}

const card = (...children) => el("div", { className: "card" }, ...children);
const listCard = (entries, emptyText) =>
  card(el("ul", {}, ...(entries.length ? entries : [el("li", { className: "none", textContent: emptyText })])));

// Adding from a list must not silently change an invoice that was already sent.
const mayChangeInvoice = () => !isLocked() || unlockInvoice();

function deleteSaved(kind, record, name) {
  if (!confirm(`Delete "${name}" from saved ${KINDS[kind].many}?`)) return;
  forget(kind, record);
  refresh();
  renderPage();
}

// The amount box that opens under an unpaid invoice.
function paymentForm(record) {
  const amount = el("input", { type: "number", min: "0", step: "any", required: true });
  const date = el("input", { type: "date", required: true, value: isoDate() });
  const form = el("form", { className: "payment-form", hidden: true },
    el("label", {}, "Amount received", amount),
    el("label", {}, "Date received", date),
    el("button", { type: "submit", className: "primary", textContent: "Record payment" }));
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    recordPayment(record, amount.value, date.value);
  });
  return form;
}

function invoiceEntry(record) {
  const { status } = record;
  const show = (units) => money(units, record.currency);
  const received = receivedUnits(record);
  const overdue = status === "unpaid" && record.dueDate && record.dueDate < isoDate();
  const form = status === "unpaid" || status === "paid" ? paymentForm(record) : null;
  const togglePayment = () => {
    form.hidden = !form.hidden;
    if (!form.hidden) form.querySelector("input").focus();
  };

  // A draft is still being worked on, so its button says Edit.
  const actions = [[status === "draft" ? "Edit" : "Open", () => openRecord(record)]];
  if (status === "draft") actions.push(["Mark unpaid", () => updateRecord(record, { status: "unpaid" })]);
  if (status === "unpaid") {
    actions.push(
      record.sent
        ? ["Mark not sent", () => updateRecord(record, { sent: "" })]
        : ["Mark sent", () => updateRecord(record, { sent: isoDate() })],
      ["Record payment", togglePayment],
      ["Mark paid", () => updateRecord(record, { status: "paid" })],
      ["Cancel invoice", () => {
        const note = received ? ` It has ${show(received)} in payments recorded.` : "";
        if (confirm(`Cancel invoice ${record.number}?${note}`)) updateRecord(record, { status: "cancelled" });
      }]
    );
    if (received) actions.push(["Undo last payment", () => undoPayment(record)]);
  }
  if (status === "paid") {
    if (excessUnits(record)) {
      actions.push(["Move to next invoice", () => moveCredit(record)]);
      actions.push(record.overpay === "refund"
        ? ["Mark refunded", () => markRefunded(record)]
        : ["Needs refund", () => updateRecord(record, { overpay: "refund" })]);
    }
    actions.push(["Extra payment", togglePayment]);
    if (receivedUnits(record) > totals(record).total) actions.push(["Undo last payment", () => undoPayment(record)]);
    if (record.refunds?.length) actions.push(["Undo refund", () => undoRefund(record)]);
    actions.push(["Mark unpaid", () => updateRecord(record, { status: "unpaid" })]);
  }
  if (status === "cancelled") actions.push(["Reopen as unpaid", () => updateRecord(record, { status: "unpaid" })]);
  if (status === "unpaid") actions.push(["Email to client", () => emailInvoice(record)]);
  if (status === "paid") actions.push(["Email receipt", () => emailInvoice(record)]);
  actions.push(["Duplicate", () => duplicateInvoice(record)]);
  actions.push(["Delete", () => deleteRecord(record)]);

  const item = entry(
    `${record.number || "No number"} — ${record.buyer.name || "No client yet"}`,
    [
      `${formatDate(record.date)} · ${show(totals(record).total)}`,
      status === "unpaid" && `Due ${formatDate(record.dueDate)}${overdue ? " — overdue" : ""}`,
      status === "unpaid" && (record.sent ? `Sent ${formatDate(record.sent)}` : "Not sent yet"),
      status === "unpaid" && received > 0 && `Partially paid: ${show(received)} · Balance ${show(balanceUnits(record))}`,
      status === "paid" && (paidOn(record)
        ? `Paid ${formatDate(paidOn(record))} · took ${daysToPay(record) ?? "?"} days`
        : "Payment date not recorded"),
      status === "paid" && (record.receiptSent ? `Receipt sent ${formatDate(record.receiptSent)}` : "Receipt not sent"),
      ...(status === "paid" ? creditLines(record) : []),
      record.id === invoice.id && "Open now",
    ],
    actions
  );
  item.dataset.search = searchWords(record);
  if (form) item.append(form);
  if (status === "paid") {
    const date = el("input", { type: "date", value: paidOn(record), max: isoDate() });
    date.addEventListener("change", () => {
      if (date.value) updateRecord(record, { paidDate: date.value });
    });
    item.append(el("label", { className: "paid-date" }, "Date paid", date));
  }
  return item;
}

function invoicePage(status) {
  const records = library.invoices
    .filter((record) => record.status === status)
    .sort((a, b) => a.number.localeCompare(b.number, undefined, { numeric: true }));
  const help = {
    draft: "No drafts. Click Save draft to keep an invoice and its number.",
    unpaid: "No unpaid invoices. After printing or emailing one, confirm it and it appears here.",
    paid: "No paid invoices yet. Use Mark paid on an unpaid invoice.",
    cancelled: "No cancelled invoices.",
  };
  if (!records.length) return [listCard([], help[status])];
  const list = listCard(records.map(invoiceEntry), help[status]);
  list.querySelector("ul").append(el("li", { className: "none no-match", textContent: "No invoices match your search.", hidden: true }));
  return [searchBox(), list];
}

// A small form for adding a saved buyer or item from its own page.
function addForm(kind, title, fields) {
  const inputs = fields.map(([key, label, props = {}]) => {
    const { choices, ...rest } = props;
    const input = choices
      ? el("select", { name: key }, ...choices.map(([value, text]) => el("option", { value, textContent: text })))
      : el(props.rows ? "textarea" : "input", { ...rest, name: key });
    if (props.type === "tel") input.addEventListener("input", () => formatPhoneInput(input));
    return [key, input, el("label", { className: props.rows ? "wide" : "" }, label, input)];
  });
  const form = el("form", { autocomplete: "off" }, el("h3", { textContent: title }),
    el("div", { className: "grid" }, ...inputs.map(([, , label]) => label)),
    el("div", { className: "buttons end" }, el("button", { type: "submit", className: "primary", textContent: "Add" })));
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const base = kind === "item" ? blankItem() : blankParty();
    const record = { ...base, ...Object.fromEntries(inputs.map(([key, input]) => [key, input.value.trim()])) };
    const saved = findSaved(kind, record);
    if (saved && !confirm(`"${saved[KINDS[kind].id]}" is already saved. Replace it?`)) return;
    remember(kind, record);
    refresh();
    renderPage();
  });
  return card(form);
}

const PAGES = {
  draft: () => invoicePage("draft"),
  unpaid: () => invoicePage("unpaid"),
  paid: () => invoicePage("paid"),
  cancelled: () => invoicePage("cancelled"),
  statistics: () => statsPage(),
  help: () => helpPage(),

  items: () => [
    importCard("item"),
    addForm("item", "Add an item or service", [
      ["description", "Item or service", { required: true }],
      ["price", "Price", { type: "number", min: "0", step: "any", placeholder: "0.00" }],
      ["noTax", "Tax", { choices: [["", "Charge tax"], ["yes", "No tax"]] }],
    ]),
    listCard(library.items.map(itemEntry), "No items saved yet."),
  ],

  buyers: () => [
    importCard("buyer"),
    addForm("buyer", "Add a client", [
      ["name", "Company or client name", { required: true }],
      ["email", "Email", { type: "email" }],
      ["address", "Address", { rows: 2 }],
      ["phone", "Phone", { type: "tel" }],
    ]),
    partyList("buyer"),
  ],

  sellers: () => [
    importCard("seller"),
    addForm("seller", "Add a business", [
      ["name", "Business or your name", { required: true }],
      ["email", "Email", { type: "email" }],
      ["address", "Address", { rows: 2 }],
      ["phone", "Phone", { type: "tel" }],
      ["taxId", "Tax ID"],
      ["logo", "Select a logo", {
        choices: [["", "No logo"], ...library.logos.map((logo) => [logo.data, logo.name])],
      }],
    ]),
    partyList("seller"),
  ],

  logos: () => {
    const input = el("input", { type: "file", accept: "image/*", multiple: true });
    input.addEventListener("change", async () => {
      await uploadLogos(input);
      refresh();
      renderPage();
    });
    return [
      card(el("label", {}, "Add logos (you can choose several)", input)),
      listCard(library.logos.map((logo) =>
        entry(logo.name, [], [
          ["Use on invoice", () => { if (mayChangeInvoice()) { setLogo(logo.data); show("invoice"); } }],
          ["Delete", () => deleteLogo(logo)],
        ], logo.data)
      ), "No logos saved yet."),
    ];
  },

  payments: () => [
    el("p", { textContent: "Save as many options as you need for each method. The default one is filled in on new invoices." }),
    ...PAYMENT_METHODS.map(paymentCard),
  ],

  settings: () => {
    const settings = library.settings;
    const currency = document.querySelector('[data-field="currency"]').cloneNode(true);
    currency.removeAttribute("data-field");
    currency.disabled = false; // the invoice's own box may be locked
    const dueDays = el("input", { type: "number", min: "0", max: "3650", step: "1" });
    const tax = el("input", { type: "number", min: "0", step: "any" });
    const notes = el("textarea", { rows: 3 });
    const showPayments = el("input", { type: "checkbox" });
    const saved = el("p", { role: "status" });
    currency.value = settings.currency;
    dueDays.value = settings.dueDays;
    tax.value = settings.tax;
    notes.value = settings.notes;
    showPayments.checked = settings.showPayments;

    const form = el("form", {},
      el("div", { className: "grid" },
        el("label", { className: "wide" }, "Default currency", currency),
        el("label", {}, "Days until payment is due", dueDays),
        el("label", {}, "Default tax (%)", tax),
        el("label", { className: "wide" }, "Default notes or terms", notes)),
      el("label", { className: "check" }, showPayments, "Include payment options on new invoices"));
    form.addEventListener("submit", (event) => event.preventDefault());
    form.addEventListener("change", () => {
      library.settings = cleanSettings({
        ...library.settings, currency: currency.value, dueDays: dueDays.value,
        tax: tax.value, notes: notes.value, showPayments: showPayments.checked,
      });
      saveLibrary();
      // An untouched new invoice picks up the change right away.
      if (!invoice.id && !hasContent(invoice)) {
        applyDefaults(invoice);
      }
      syncRecord();
      save();
      renderAll();
      saved.textContent = "Settings saved.";
      // Keep this form on screen so the next field keeps the cursor.
    });
    return [card(el("p", { textContent: "These are used for new invoices. Changes save automatically." }), form, saved)];
  },

  backup: () => {
    const download = el("button", { type: "button", textContent: "Back up to file" });
    download.addEventListener("click", backUp);
    const upload = el("button", { type: "button", textContent: "Restore from file" });
    upload.addEventListener("click", () => document.getElementById("restore-file").click());
    return [card(
      el("p", { textContent: library.lastBackup ? `Last backup: ${formatDate(library.lastBackup)}.` : "No backup made yet." }),
      el("p", { textContent: "Download everything saved here as a file, or bring it back from one. The file includes your payment details, so keep it somewhere private." }),
      el("div", { className: "buttons" }, download, upload)
    ), desktop && dataFolderCard(), card(
      el("p", { textContent: "A spreadsheet of every invoice, with totals, tax and payments. It cannot be restored from; use a backup for that." }),
      exportButton(library.invoices)
    )].filter(Boolean);
  },
};

function paymentCard(method) {
  const entries = savedOptions(method.key).map((option, i) => {
    const title = option.name || `${method.label} ${i + 1}`;
    const actions = [["Use on invoice", () => { if (mayChangeInvoice()) { useOption(option); show("invoice"); } }]];
    if (i > 0) actions.push(["Make default", () => {
      library.paymentOptions.splice(library.paymentOptions.indexOf(option), 1);
      library.paymentOptions.unshift(option);
      saveLibrary();
      renderPaymentEditor();
      renderPage();
    }]);
    actions.push(["Delete", () => {
      if (!confirm(`Delete "${title}" from saved payment options?`)) return;
      library.paymentOptions.splice(library.paymentOptions.indexOf(option), 1);
      saveLibrary();
      renderPaymentEditor();
      refresh();
      renderPage();
    }]);
    return entry(title, [option.details, i === 0 && "Default"], actions);
  });

  const name = el("input", { placeholder: "For example, Business checking" });
  const details = el("textarea", { rows: 2, placeholder: method.hint, required: true });
  const form = el("form", { autocomplete: "off", className: "option-form" },
    el("label", {}, "Name (optional)", name),
    el("label", {}, `${method.label} details`, details),
    el("div", { className: "buttons end" }, el("button", { type: "submit", className: "primary", textContent: "Add" })));
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (findOption(method.key, details.value)) return alert("Those details are already saved.");
    saveOption(method.key, details.value.trim(), name.value.trim());
    renderPaymentEditor();
    refresh();
    renderPage();
  });
  return card(el("h3", { textContent: method.label }), el("ul", {}, ...entries), form);
}

function useOption({ method, details }) {
  invoice.showPayments = true;
  invoice.payments[method] = { enabled: true, details };
  update();
  renderAll();
}

function itemEntry(item) {
  const row = entry(item.description + priceLabel(item), [item.noTax && "No tax"], [
    ["Edit", () => row.replaceWith(itemEditForm(item))],
    ["Delete", () => deleteSaved("item", item, item.description)],
  ]);
  return row;
}

function applyEdit(kind, saved, changes) {
  const clash = findSaved(kind, changes);
  if (clash && clash !== saved) return alert(`"${clash[KINDS[kind].id]}" is already saved.`);
  const before = { ...saved };
  Object.assign(saved, changes);
  library[KINDS[kind].list].sort((a, b) => idOf(kind, a).localeCompare(idOf(kind, b)));
  saveLibrary();

  // The open invoice follows along, unless it has already gone out.
  if (!ISSUED_STATUSES.includes(invoice.status)) {
    for (const target of kind === "item" ? invoice.items : [invoice[kind]]) {
      if (sameAs(kind, before, target)) Object.assign(target, changes);
    }
    syncRecord();
    save();
    renderAll();
  } else refresh();
  renderPage();
}

function editForm(kind, saved, fields) {
  const inputs = fields.map(([key, label, props = {}]) => {
    const { choices, wide, ...rest } = props;
    const input = choices
      ? el("select", {}, ...choices.map(([value, text]) => el("option", { value, textContent: text })))
      : el(rest.rows ? "textarea" : "input", rest);
    input.value = saved[key] || "";
    if (rest.type === "tel") input.addEventListener("input", () => formatPhoneInput(input));
    return [key, input, el("label", { className: wide ? "wide" : "" }, label, input)];
  });
  const cancel = el("button", { type: "button", textContent: "Cancel" });
  cancel.addEventListener("click", renderPage);
  const form = el("form", { autocomplete: "off", className: "edit-form" },
    el("div", { className: "grid" }, ...inputs.map(([, , label]) => label)),
    el("div", { className: "buttons end" }, cancel,
      el("button", { type: "submit", className: "primary", textContent: "Save" })));
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const changes = Object.fromEntries(inputs.map(([key, input]) =>
      [key, key === "logo" ? input.value : input.value.trim()]));
    if (changes[KINDS[kind].id]) applyEdit(kind, saved, changes);
  });
  return el("li", {}, form);
}

const itemEditForm = (item) => editForm("item", item, [
  ["description", "Item or service", { required: true }],
  ["price", "Price", { type: "number", min: "0", step: "any" }],
  ["noTax", "Tax", { choices: [["", "Charge tax"], ["yes", "No tax"]] }],
]);

function partyEditForm(kind, party) {
  const fields = [
    ["name", kind === "seller" ? "Business or your name" : "Company or client name", { required: true }],
    ["email", "Email", { type: "email" }],
    ["address", "Address", { rows: 2, wide: true }],
    ["phone", "Phone", { type: "tel" }],
  ];
  if (kind === "seller") {
    fields.push(["taxId", "Tax ID"]);
    const choices = [["", "No logo"], ...library.logos.map((logo) => [logo.data, logo.name])];
    // Keep a logo that has since been removed from the Logos page.
    if (party.logo && !library.logos.some((logo) => logo.data === party.logo)) choices.push([party.logo, "Current logo"]);
    fields.push(["logo", "Select a logo", { choices }]);
  }
  return editForm(kind, party, fields);
}

const sortItems = () => library.items.sort((a, b) => idOf("item", a).localeCompare(idOf("item", b)));

const IMPORT_HELP = {
  item: "the item or service in one column and the price in another, such as columns headed Item and Price",
  buyer: "columns headed Name, Email, Address and Phone. Only Name is required",
  seller: "columns headed Name, Email, Address and Phone. Only Name is required",
};

function importCard(kind) {
  const input = el("input", { type: "file", accept: ".xlsx,.csv" });
  input.addEventListener("change", async () => {
    const [file] = input.files;
    if (file) await importFile(kind, file);
    input.value = "";
  });
  const sample = el("button", { type: "button", textContent: "Download sample Excel file" });
  sample.addEventListener("click", () => {
    const url = URL.createObjectURL(sampleWorkbook(SAMPLES[kind]));
    el("a", { href: url, download: SAMPLES[kind].file }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  return card(
    el("h3", { textContent: "Upload from Excel" }),
    el("p", { textContent: "Not sure how to set it out? Download the sample, replace the example rows with your own, save it, then upload it here." }),
    el("div", { className: "buttons sample" }, sample),
    el("p", { textContent: `Choose an .xlsx or .csv file with ${IMPORT_HELP[kind]}. Only the first sheet is read.` }),
    el("label", {}, "Spreadsheet file", input)
  );
}

async function importFile(kind, file) {
  const { list: listName, id, fields } = KINDS[kind];
  let found;
  try {
    const rows = await readRows(file);
    found = kind === "item" ? rowsToItems(rows) : rowsToParties(rows).map((p) => ({ ...p, phone: formatPhone(p.phone) }));
  } catch {
    alert("That file could not be read. Use an .xlsx or .csv file under 5 MB. Older .xls files need to be re-saved as .xlsx.");
    return;
  }
  if (!found.length) return alert(`No ${KINDS[kind].many} were found in that file.`);

  const updates = found.filter((record) => findSaved(kind, record)).length;
  const summary = `${found.length - updates} new` + (updates ? `, ${updates} already saved (their details will be updated)` : "");
  if (!confirm(`Found ${found.length} ${found.length === 1 ? KINDS[kind].one : KINDS[kind].many}: ${summary}. Import?`)) return;

  for (const record of found) {
    const saved = findSaved(kind, record);
    if (!saved) {
      library[listName].push({ ...Object.fromEntries(fields.map((f) => [f, ""])), ...record });
    } else {
      // A blank cell keeps what was saved before.
      for (const field of fields) if (field !== id && record[field]) saved[field] = record[field];
    }
  }
  library[listName].sort((a, b) => idOf(kind, a).localeCompare(idOf(kind, b)));
  saveLibrary();
  refresh();
  renderPage();
}

function partyList(kind) {
  const entries = library[KINDS[kind].list].map((party) => {
    const row = entry(party.name, [party.address, party.email, party.phone, party.taxId && `Tax ID: ${party.taxId}`], [
      ["Use on invoice", () => { if (mayChangeInvoice()) { useParty(kind, party); show("invoice"); } }],
      ["Edit", () => row.replaceWith(partyEditForm(kind, party))],
      ["Delete", () => deleteSaved(kind, party, party.name)],
    ], party.logo);
    return row;
  });
  return listCard(entries, `No ${KINDS[kind].many} saved yet.`);
}

function renderPage() {
  if (view === "invoice") return;
  const title = VIEWS.find(([key]) => key === view)[1];
  page.replaceChildren(el("h2", { textContent: title }), ...PAGES[view]());
  filterList();
}

function useParty(kind, party) {
  invoice[kind] = { ...blankParty(), ...party };
  fillFields();
  update();
}

function useItem(saved) {
  const item = { ...blankItem(), ...saved };
  // Use an empty row if there is one, so no blank line is left behind.
  const empty = invoice.items.findIndex((i) => !i.description.trim() && i.price === "");
  if (empty >= 0) invoice.items[empty] = item;
  else invoice.items.push(item);
  renderItemEditor();
  update();
}

function renderItemEditor() {
  itemsBox.replaceChildren(
    ...invoice.items.map((item, index) => {
      const remove = el("button", { type: "button", className: "remove", textContent: "Remove" });
      remove.disabled = invoice.items.length === 1;
      remove.addEventListener("click", () => {
        invoice.items.splice(index, 1);
        renderItemEditor();
        update();
      });
      const keep = el("button", { type: "button", className: "save-item" });
      keep.addEventListener("click", () => {
        remember("item", item);
        renderLibrary();
      });
      const taxed = el("input", { type: "checkbox", checked: !item.noTax });
      taxed.addEventListener("change", () => {
        item.noTax = taxed.checked ? "" : "yes";
        update();
      });
      return el(
        "div",
        { className: "item-row" },
        itemInput(item, "description", "Item or service", { rows: 1 }),
        itemInput(item, "quantity", "Quantity", { type: "number", min: "0", step: "any" }),
        itemInput(item, "price", "Price", { type: "number", min: "0", step: "any", placeholder: "0.00" }),
        keep,
        remove,
        el("div", { className: "item-foot" },
          el("span", { className: "item-math" }),
          el("label", { className: "check" }, taxed, "Charge tax"))
      );
    })
  );
}

function renderPaymentEditor() {
  paymentsBox.hidden = !invoice.showPayments;
  paymentsBox.replaceChildren(
    ...PAYMENT_METHODS.map((method) => {
      const state = invoice.payments[method.key];
      const options = savedOptions(method.key);
      const checkbox = el("input", { type: "checkbox", checked: state.enabled });
      const select = el("select", { hidden: !options.length },
        el("option", { value: "", textContent: "Choose a saved option…" }),
        ...options.map((o, i) => el("option", { value: String(i), textContent: o.name || o.details.split("\n")[0] })));
      select.setAttribute("aria-label", `Saved ${method.label} options`);
      const details = el("textarea", { rows: 2, placeholder: method.hint, value: state.details });
      details.setAttribute("aria-label", `${method.label} details`);
      const keep = el("button", { type: "button" });
      const box = el("div", { className: "option-box", hidden: !state.enabled }, select, details, keep);

      // Keeps the dropdown and Save button matching what is in the box.
      const sync = () => {
        const saved = findOption(method.key, details.value);
        select.value = saved ? String(options.indexOf(saved)) : "";
        keep.textContent = saved ? "Saved ✓" : "Save this option";
        keep.disabled = Boolean(saved) || !details.value.trim();
      };
      const change = () => {
        state.details = details.value;
        sync();
        update();
      };
      checkbox.addEventListener("change", () => {
        state.enabled = checkbox.checked;
        if (state.enabled && !state.details) details.value = defaultDetails(method.key);
        box.hidden = !checkbox.checked;
        change();
      });
      select.addEventListener("change", () => {
        if (!options[select.value]) return;
        details.value = options[select.value].details;
        change();
      });
      details.addEventListener("input", change);
      keep.addEventListener("click", () => {
        saveOption(method.key, details.value);
        renderPaymentEditor();
        refresh();
      });
      sync();
      return el("div", {}, el("label", { className: "check" }, checkbox, method.label), box);
    })
  );
}

// ---------- Preview ----------

function formatDate(iso) {
  if (!iso) return "—";
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

function partyBlock(title, party, placeholder) {
  return el(
    "div",
    { className: "party" },
    el("h3", { textContent: title }),
    el("strong", { textContent: party.name || placeholder }),
    ...[party.address, party.email, party.phone, party.taxId && `Tax ID: ${party.taxId}`]
      .map((line) => line && el("div", { textContent: line }))
  );
}

function renderPreview() {
  const shown = withCredit(invoice); // includes credit waiting for this buyer
  const t = totals();
  const filledItems = invoice.items.filter((item) => item.description.trim() || toNumber(item.price));
  const methods = PAYMENT_METHODS.filter((m) => invoice.payments[m.key].enabled);

  const rows = filledItems.map((item) =>
    el(
      "tr",
      {},
      el("td", { textContent: itemLabel(invoice, item) }),
      el("td", { textContent: String(toNumber(item.quantity)) }),
      el("td", { className: "operator", textContent: "×" }),
      el("td", { textContent: money(toUnits(toNumber(item.price))) }),
      el("td", { className: "operator", textContent: "=" }),
      el("td", { textContent: money(lineUnits(item)) })
    )
  );
  if (!rows.length) {
    rows.push(el("tr", {}, el("td", { colSpan: 6, className: "empty", textContent: "No items added yet" })));
  }

  const totalRow = (label, value, className = "") =>
    el("div", { className }, el("span", { textContent: label }), el("span", { textContent: value }));

  preview.replaceChildren(
    el(
      "div",
      { className: "invoice-head" },
      el(
        "div",
        {},
        invoice.seller.logo && el("img", { className: "logo", src: invoice.seller.logo, alt: "Company logo" }),
        el("h2", { textContent: "INVOICE" }),
        stampText(invoice) && el("div", { className: invoice.status === "paid" ? "stamp paid" : "stamp", textContent: stampText(invoice) })
      ),
      el(
        "div",
        { className: "meta" },
        el("div", { textContent: invoice.number }),
        el("div", { textContent: `Date: ${formatDate(invoice.date)}` }),
        el("div", { textContent: `Due: ${formatDate(invoice.dueDate)}` }),
        invoice.po && el("div", { textContent: `PO: ${invoice.po}` })
      )
    ),
    el(
      "div",
      { className: "parties" },
      partyBlock("From", invoice.seller, "Business name"),
      partyBlock("Bill to", invoice.buyer, "Client name")
    ),
    el(
      "table",
      {},
      el("thead", {}, el("tr", {}, ...["Description", "Qty", "", "Price", "", "Amount"].map((h) => el(h ? "th" : "td", { textContent: h })))),
      el("tbody", {}, ...rows)
    ),
    el(
      "div",
      { className: "totals" },
      totalRow("Subtotal", money(t.subtotal)),
      t.discount > 0 && totalRow(`Discount (${Math.min(100, toNumber(invoice.discount))}%)`, `−${money(t.discount)}`),
      t.tax > 0 && totalRow(`Tax (${toNumber(invoice.tax)}%)`, money(t.tax)),
      ...paymentSummary(shown).map(([label, value, grand]) => totalRow(label, value, grand ? "grand" : ""))
    )
  );

  if (invoice.showPayments && methods.length) {
    preview.append(
      el(
        "div",
        { className: "section" },
        el("h3", { textContent: "Payment options" }),
        ...methods.map((m) =>
          el(
            "div",
            { className: "method" },
            el("strong", { textContent: m.label }),
            el("div", { textContent: invoice.payments[m.key].details })
          )
        )
      )
    );
  }

  if (invoice.notes.trim()) {
    preview.append(
      el("div", { className: "section" }, el("h3", { textContent: "Notes" }), el("div", { textContent: invoice.notes }))
    );
  }
}

function refresh() {
  renderLibrary();
}

function update() {
  syncRecord();
  save();
  renderLibrary();
  renderPreview();
}

function renderAll() {
  fillFields();
  renderItemEditor();
  renderPaymentEditor();
  renderLibrary();
  renderPreview();
}

// ---------- Events ----------

editor.addEventListener("submit", (event) => event.preventDefault());

editor.addEventListener("input", (event) => {
  const input = event.target;
  if (!input.dataset.field) return; // item rows, payments and dropdowns have their own handlers
  if (input.type === "tel") formatPhoneInput(input);
  const movesDue = input.dataset.field === "date";
  if (movesDue) lastTerm = termOf(invoice) ?? lastTerm;
  setPath(input.dataset.field, input.type === "checkbox" ? input.checked : input.value);
  // The due date moves with the invoice date, keeping the same number of days.
  if (movesDue && validDate(invoice.date)) {
    invoice.dueDate = dateAfter(invoice.date, lastTerm ?? Number(library.settings.dueDays));
    editor.querySelector('[data-field="dueDate"]').value = invoice.dueDate;
  }
  if (input.dataset.field === "showPayments") paymentsBox.hidden = !input.checked;
  update();
});

for (const kind of ["seller", "buyer"]) {
  document.getElementById(`${kind}-select`).addEventListener("change", (event) => {
    const chosen = library[KINDS[kind].list][event.target.value];
    if (chosen) useParty(kind, chosen);
  });
  document.getElementById(`${kind}-save`).addEventListener("click", () => {
    remember(kind, invoice[kind]);
    renderLibrary();
  });
}

document.getElementById("item-select").addEventListener("change", (event) => {
  const chosen = library.items[event.target.value];
  if (chosen) useItem(chosen);
});

document.getElementById("add-item").addEventListener("click", () => {
  invoice.items.push(blankItem());
  renderItemEditor();
  update();
  itemsBox.lastElementChild.querySelector("textarea").focus();
});

document.getElementById("save-draft").addEventListener("click", () => setStatus("draft"));
document.getElementById("status").addEventListener("change", (event) => {
  if (event.target.value) setStatus(event.target.value);
});
for (const button of document.querySelectorAll("[data-clear]")) {
  button.addEventListener("click", () => clearSection(button.dataset.clear));
}

document.getElementById("logo-remove").addEventListener("click", () => setLogo(""));
const restoreFile = document.getElementById("restore-file");
restoreFile.addEventListener("change", async () => {
  if (restoreFile.files[0]) await restore(restoreFile.files[0]);
  restoreFile.value = ""; // so the same file can be chosen again
});

document.getElementById("new-invoice").addEventListener("click", () => {
  const fate = invoice.id ? `This one stays in your ${invoice.status} invoices.` : "This one is cleared. To keep it, cancel and click Save draft.";
  if (!confirm(`Start a new invoice? ${fate} Your business details carry over, and your default settings are applied.`)) return;
  rememberAll();
  // A saved invoice holds its own number; anything else with content has used one up.
  if (!invoice.id && hasContent(invoice)) markIssued(invoice.number);
  const { number } = invoice;
  const seller = (ISSUED_STATUSES.includes(invoice.status) && findSaved("seller", invoice.seller)) || invoice.seller;
  const payments = Object.fromEntries(PAYMENT_METHODS.map(({ key }) =>
    [key, { enabled: invoice.payments[key].enabled, details: defaultDetails(key) }]));
  const next = nextNumber(number);
  invoice = { ...blankInvoice(), seller: { ...blankParty(), ...seller }, payments, number: next };
  applyDefaults(invoice);
  save();
  renderAll();
  show("invoice");
});

document.getElementById("email").addEventListener("click", () => emailInvoice(invoice));

document.getElementById("duplicate").addEventListener("click", () => duplicateInvoice(invoice));

document.getElementById("print").addEventListener("click", () => {
  if (numberHolder(invoice.number)) {
    alert(`Another saved invoice already has number ${invoice.number}. Change the invoice number first.`);
    return;
  }
  const missing = problems(invoice);
  if (missing.length) return alert(problemText(missing));
  show("invoice");
  window.print();
});

// Printing changes nothing by itself: the browser does not say whether the
// dialog was cancelled, so the app asks afterwards.
let printing = "";
window.addEventListener("beforeprint", () => {
  const ready = !problems(invoice).length && !numberHolder(invoice.number);
  document.body.classList.toggle("cannot-print", !ready); // also covers Ctrl+P
  printing = ready && !ISSUED_STATUSES.includes(invoice.status) ? invoice.number : "";
  document.title = invoice.number || "Invoice"; // the suggested PDF file name
});
window.addEventListener("afterprint", () => {
  document.title = "ClearLedger";
  document.body.classList.remove("cannot-print");
  printedNumber = printing;
  renderNotices();
});

renderAll();
// Writes the data file at once, so it is complete and can be restored from.
if (desktop) {
  save();
  saveLibrary();
}
