// Emailing an invoice to the buyer. Email and Gmail links cannot carry a file, so
// the PDF goes inside a downloaded email file instead (or is downloaded to be
// attached by hand). Uses helpers from app.js and pdf.js.

// How many days late an unpaid invoice is; 0 if it is not late.
const daysLate = (doc) =>
  doc.status === "unpaid" && validDate(doc.dueDate) && doc.dueDate < isoDate() && balanceUnits(doc) > 0
    ? daysBetween(doc.dueDate, isoDate())
    : 0;

function emailMessage(original, reminder = false) {
  const doc = withCredit(original);
  const show = (units) => money(units, doc.currency);
  const { subtotal, discount, tax, total } = totals(doc);
  const paid = doc.status === "paid";
  const paidDate = paid ? paidOn(doc) : "";
  const received = paid ? total : Math.min(total, receivedUnits(doc));
  const seller = doc.seller.name.trim();
  const paidNote = paid ? ` (paid${paidDate ? ` ${formatDate(paidDate)}` : ""})` : "";
  const late = reminder ? daysLate(doc) : 0;
  const subject = `${paid ? "Paid in full: " : late ? "Overdue reminder: " : ""}Invoice ${doc.number}${seller ? ` from ${seller}` : ""}${paidNote}`;

  const lines = [
    `Hello ${doc.buyer.name.trim() || "there"},`,
    "",
    paid
      ? `Thank you for your payment. Invoice ${doc.number} was paid in full` +
        `${paidDate ? ` on ${formatDate(paidDate)}` : ""}, and nothing more is owed on it.`
      : late
        ? `This is a friendly reminder that invoice ${doc.number} was due on ${formatDate(doc.dueDate)} ` +
          `and is now ${late} day${late === 1 ? "" : "s"} overdue. The balance is ${show(total - received)}.\n\n` +
          "If you have already paid, thank you, and please ignore this message."
        : `Here is invoice ${doc.number}. The amount due is ${show(total - received)}, due ${formatDate(doc.dueDate)}.`,
    "",
    `Invoice date: ${formatDate(doc.date)}`,
    ...(doc.po ? [`PO number: ${doc.po}`] : []),
    "",
    ...doc.items
      .filter((item) => item.description.trim() || toNumber(item.price))
      .map((item) => `- ${itemLabel(doc, item).trim()}: ${toNumber(item.quantity)} × ` +
        `${show(toUnits(toNumber(item.price), doc.currency))} = ${show(lineUnits(item, doc.currency))}`),
    "",
    `Subtotal: ${show(subtotal)}`,
  ];
  if (discount) lines.push(`Discount: −${show(discount)}`);
  if (tax) lines.push(`Tax: ${show(tax)}`);
  lines.push(`Total: ${show(total)}`);

  const payments = doc.receipts?.filter((r) => !r.fromId) ?? [];
  if (payments.length) {
    lines.push("", "Payments received:",
      ...payments.map((r) => `- ${formatDate(r.date)}: ${show(toUnits(toNumber(r.amount), doc.currency))}`));
  }
  const summary = paymentSummary(doc);
  if (summary.length > 1) lines.push(...summary.slice(1).map(([label, value]) => `${label}: ${value.replace(/^−/, "")}`));
  if (paidDate) lines.push(`Date paid: ${formatDate(paidDate)}`);

  const methods = PAYMENT_METHODS.filter((m) => doc.payments?.[m.key]?.enabled);
  if (!paid && doc.showPayments && methods.length) {
    lines.push("", "How to pay:", ...methods.map((m) => `${m.label}: ${doc.payments[m.key].details}`));
  }
  if (doc.notes?.trim()) lines.push("", doc.notes.trim());

  lines.push("", "Thank you,", ...[seller, doc.seller.email, doc.seller.phone, doc.seller.taxId && `Tax ID: ${doc.seller.taxId}`].filter(Boolean));
  return { subject, body: lines.join("\n") };
}

// Longer links than this are cut off or ignored by some email programs.
const MAILTO_LIMIT = 1900;

let preparingEmail = false;

// Opens the receipt email as soon as an invoice is paid in full. It waits a
// moment so that the payment is saved and any other window has closed.
function offerReceipt(id) {
  setTimeout(() => {
    const record = library.invoices.find((d) => d.id === id);
    if (record?.status === "paid" && !record.receiptSent && !problems(record).length) emailInvoice(record);
  }, 100);
}

async function emailInvoice(doc) {
  if (preparingEmail || document.querySelector(".email-dialog")) return;
  const isOpen = doc === invoice;
  const receipt = doc.status === "paid"; // noted now, as sending can change the status
  const notSent = receipt ? !doc.receiptSent : !doc.sent;
  if (doc.status === "cancelled") return alert("This invoice is cancelled, so it cannot be emailed.");
  const missing = problems(doc);
  if (missing.length) return alert(problemText(missing));
  if (isOpen && numberHolder(doc.number)) {
    return alert(`Another saved invoice already has number ${doc.number}. Change the invoice number first.`);
  }

  preparingEmail = true;
  let pdf = null;
  try {
    pdf = await makePdf(withCredit(doc));
  } catch (error) {
    console.error(error); // the email can still be sent without it
  }
  preparingEmail = false;

  const overdue = daysLate(doc) > 0;
  const message = emailMessage(doc, overdue);
  const filename = pdfName(doc);
  const attach = pdf && el("input", { type: "checkbox", checked: true });
  const savePdf = () => download(filename, pdf, "application/pdf");
  const to = el("input", { type: "text", value: doc.buyer.email || findSaved("buyer", doc.buyer)?.email || "" });
  const subject = el("input", { type: "text", value: message.subject });
  const body = el("textarea", { rows: 14, value: message.body });
  const reminder = overdue && el("input", { type: "checkbox", checked: true });
  if (reminder) {
    reminder.addEventListener("change", () => {
      const next = emailMessage(doc, reminder.checked);
      subject.value = next.subject;
      body.value = next.body;
    });
  }
  const status = el("p", { role: "status" });

  // Opening or copying the message sends nothing, so the invoice only changes
  // when the user says they have sent it.
  let confirmSent = null;
  const handedOver = () => {
    if (confirmSent) confirmSent.hidden = false;
  };
  const markAsSent = () => {
    if (isOpen && !ISSUED_STATUSES.includes(invoice.status)) setStatus("unpaid");
    const record = library.invoices.find((d) => d.id === doc.id);
    if (receipt && record?.status === "paid") updateRecord(record, { receiptSent: isoDate() });
    else if (!receipt && record && !record.sent) updateRecord(record, { sent: isoDate() });
    dialog.close();
  };

  const copy = () => {
    body.select();
    return document.execCommand("copy");
  };

  const button = (label, onClick, className = "") => {
    const node = el("button", { type: "button", textContent: label, className });
    node.addEventListener("click", onClick);
    return node;
  };

  const address = () => encodeURIComponent(to.value.trim()).replace(/%40/g, "@").replace(/%2C/g, ",");

  const openMailApp = async () => {
    if (attach?.checked) {
      const eml = buildEml({ to: to.value.trim(), subject: subject.value, body: body.value, pdf, filename });
      const emlName = filename.replace(/pdf$/, "eml");
      if (desktop && await desktop.openEmailFile(emlName, eml)) {
        status.textContent = "Your email program has the message with the PDF attached. Press Send there.";
        return handedOver();
      }
      download(emlName, eml, "message/rfc822");
      status.textContent = "Email file downloaded. Open it from your Downloads to see the message with the PDF attached, then press Send. " +
        "If it has no Send button, use Download PDF and attach the file to a new email yourself.";
      return handedOver();
    }
    status.textContent = "Press Send in your email program.";
    const base = `mailto:${address()}?subject=${encodeURIComponent(subject.value)}`;
    let url = `${base}&body=${encodeURIComponent(body.value.replace(/\r?\n/g, "\r\n"))}`;
    if (url.length > MAILTO_LIMIT) {
      if (!copy()) return (status.textContent = "This message is too long to fill in. Select it, copy it, and paste it into your email.");
      alert("This message is too long to fill in automatically. It has been copied, so paste it into the email (Ctrl+V).");
      url = base;
    }
    if (desktop) desktop.openLink(url);
    else el("a", { href: url }).click();
    handedOver();
  };

  const openGmail = () => {
    const query = new URLSearchParams({ view: "cm", fs: "1", to: to.value.trim(), su: subject.value, body: body.value });
    const url = `https://mail.google.com/mail/?${query}`;
    if (desktop) desktop.openLink(url);
    else window.open(url, "_blank", "noopener");
    handedOver();
    if (!attach?.checked) return (status.textContent = "Gmail opened in your browser.");
    savePdf();
    status.textContent = `Gmail opened in your browser. Save ${filename}, then drag it into the message to attach it.`;
  };

  const dialog = el("dialog", { className: "email-dialog" },
    el("h2", { textContent: receipt ? `Invoice ${doc.number} is paid in full` : `Email invoice ${doc.number}` }),
    receipt && notSent &&
      el("p", { className: "hint", textContent: "Send your client a receipt, or click Close to skip it." }),
    el("label", {}, "To", to),
    el("label", {}, "Subject", subject),
    el("label", {}, "Message", body),
    attach
      ? el("label", { className: "check" }, attach, `Attach the PDF (${filename})`)
      : el("p", { className: "hint", textContent: "The PDF could not be made. Use Print / Save as PDF and attach it yourself." }),
    doc.status === "paid" && !paidOn(doc) &&
      el("p", { className: "hint", textContent: "No payment date is recorded. Add it under Paid invoices to include it." }),
    reminder && el("label", { className: "check" }, reminder, "Word this as an overdue reminder"),
    notSent &&
      el("p", { className: "hint", textContent: "After you press Send in your email, click “I've sent it” to record it." }),
    status,
    notSent && (confirmSent = button("I've sent it", markAsSent, "primary confirm-sent")),
    el("div", { className: "buttons end" },
      button("Close", () => dialog.close()),
      pdf && button("Download PDF", savePdf),
      button("Copy message", () => {
        const copied = copy();
        status.textContent = copied ? "Message copied." : "Could not copy. Select the message and copy it.";
        if (copied) handedOver();
      }),
      button("Open in Gmail", openGmail),
      button("Open in email app", openMailApp, "primary")));

  if (confirmSent) confirmSent.hidden = true;
  dialog.addEventListener("close", () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
}
