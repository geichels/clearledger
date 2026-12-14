// Makes a PDF of an invoice so it can be attached to an email. Each page is drawn
// on a canvas and stored as a picture, so every currency and alphabet comes out
// right without shipping fonts. Uses helpers from app.js.

const PDF_SCALE = 2.5; // canvas pixels per point, sharp enough to print

async function loadPicture(src) {
  if (!src) return null;
  const picture = new Image();
  picture.src = src;
  try {
    await picture.decode();
    return picture;
  } catch {
    return null; // a damaged logo is left off
  }
}

// Draws the invoice and returns one canvas per page.
function drawInvoice(doc, logo, [width, height]) {
  const margin = 48;
  const right = width - margin;
  const bottom = height - margin;
  const colors = { navy: "#172B4D", slate: "#334155", muted: "#64748B", line: "#E2E8F0", green: "#047857", red: "#b91c1c" };
  const pages = [];
  let ctx;
  let y;

  const newPage = () => {
    const canvas = el("canvas", { width: Math.round(width * PDF_SCALE), height: Math.round(height * PDF_SCALE) });
    ctx = canvas.getContext("2d");
    ctx.scale(PDF_SCALE, PDF_SCALE);
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, width, height);
    ctx.textBaseline = "top";
    pages.push(canvas);
    y = margin;
  };
  const need = (space) => {
    if (y + space <= bottom) return false;
    newPage();
    return true;
  };

  const font = (size, weight = "normal") => (ctx.font = `${weight} ${size}px "Segoe UI", system-ui, sans-serif`);
  const write = (text, x, top, { size = 10, weight, color = colors.slate, align = "left" } = {}) => {
    font(size, weight);
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.fillText(text, x, top);
  };
  const widthOf = (text, size = 10, weight) => {
    font(size, weight);
    return ctx.measureText(text).width;
  };

  // Splits text into lines that fit, breaking very long words if necessary.
  const wrap = (text, max, size = 10, weight) => {
    const lines = [];
    for (const paragraph of String(text).split("\n")) {
      let line = "";
      for (const word of paragraph.split(/\s+/).filter(Boolean)) {
        const joined = line ? `${line} ${word}` : word;
        if (widthOf(joined, size, weight) <= max) {
          line = joined;
          continue;
        }
        if (line) lines.push(line);
        line = "";
        for (const char of word) {
          if (line && widthOf(line + char, size, weight) > max) {
            lines.push(line);
            line = "";
          }
          line += char;
        }
      }
      lines.push(line);
    }
    return lines;
  };

  const rule = (from, to, top, thickness = 1) => {
    ctx.fillStyle = colors.line;
    ctx.fillRect(from, top, to - from, thickness);
  };

  const show = (units) => money(units, doc.currency);
  newPage();

  // Heading: logo, title and stamp on the left; number and dates on the right.
  let left = margin;
  if (logo) {
    const scale = Math.min(1, 160 / logo.naturalWidth, 60 / logo.naturalHeight);
    ctx.drawImage(logo, margin, left, logo.naturalWidth * scale, logo.naturalHeight * scale);
    left += logo.naturalHeight * scale + 12;
  }
  write("INVOICE", margin, left, { size: 26, weight: "bold", color: colors.navy });
  left += 36;
  const paid = doc.status === "paid";
  const stamp = stampText(doc);
  if (stamp) {
    const color = paid ? colors.green : colors.red;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(margin, left, widthOf(stamp, 11, "bold") + 16, 20);
    write(stamp, margin + 8, left + 3, { size: 11, weight: "bold", color });
    left += 26;
  }
  let top = margin;
  for (const text of [...wrap(doc.number, 220, 12, "bold"), `Date: ${formatDate(doc.date)}`, `Due: ${formatDate(doc.dueDate)}`,
    ...(doc.po ? wrap(`PO: ${doc.po}`, 220) : [])]) {
    write(text, right, top, { align: "right" });
    top += 15;
  }
  y = Math.max(left, top) + 18;

  // From and Bill to, side by side.
  const column = (width - margin * 2 - 24) / 2;
  const party = (title, person, x) => {
    let at = y;
    write(title, x, at, { size: 8, weight: "bold", color: colors.muted });
    at += 14;
    for (const line of wrap(person.name, column, 11, "bold")) {
      write(line, x, at, { size: 11, weight: "bold" });
      at += 15;
    }
    for (const text of [person.address, person.email, person.phone, person.taxId && `Tax ID: ${person.taxId}`].filter(Boolean)) {
      for (const line of wrap(text, column)) {
        write(line, x, at);
        at += 14;
      }
    }
    return at;
  };
  y = Math.max(party("FROM", doc.seller, margin), party("BILL TO", doc.buyer, margin + column + 24)) + 22;

  // Items. The number columns are as wide as their longest value.
  const items = doc.items.filter((item) => item.description.trim() || toNumber(item.price));
  const rows = items.map((item) => [
    String(toNumber(item.quantity)),
    show(toUnits(toNumber(item.price), doc.currency)),
    show(lineUnits(item, doc.currency)),
  ]);
  const [qtyWide, priceWide, amountWide] = ["Qty", "Price", "Amount"].map((heading, i) =>
    Math.max(widthOf(heading, 9, "bold"), ...rows.map((row) => widthOf(row[i]))));
  const amountX = right;
  const equalsX = amountX - amountWide - 12;
  const priceX = equalsX - 12;
  const timesX = priceX - priceWide - 12;
  const qtyX = timesX - 12;
  const describe = Math.max(80, qtyX - qtyWide - 12 - margin);

  const tableHead = () => {
    const head = { size: 9, weight: "bold", color: colors.muted };
    write("Description", margin, y, head);
    write("Qty", qtyX, y, { ...head, align: "right" });
    write("Price", priceX, y, { ...head, align: "right" });
    write("Amount", amountX, y, { ...head, align: "right" });
    y += 17;
    rule(margin, right, y, 1.5);
    y += 7;
  };

  need(60);
  tableHead();
  items.forEach((item, i) => {
    const lines = wrap(itemLabel(doc, item), describe);
    if (need(Math.min(lines.length * 14 + 10, bottom - margin - 24))) tableHead();
    const [quantity, price, amount] = rows[i];
    write(quantity, qtyX, y, { align: "right" });
    write("×", timesX, y, { color: colors.muted, align: "center" });
    write(price, priceX, y, { align: "right" });
    write("=", equalsX, y, { color: colors.muted, align: "center" });
    write(amount, amountX, y, { align: "right" });
    for (const line of lines) {
      if (need(14)) tableHead();
      write(line, margin, y);
      y += 14;
    }
    y += 4;
    rule(margin, right, y);
    y += 7;
  });

  // Totals.
  const { subtotal, discount, tax, total } = totals(doc);
  const lines = [["Subtotal", show(subtotal)]];
  if (discount > 0) lines.push([`Discount (${Math.min(100, toNumber(doc.discount))}%)`, `−${show(discount)}`]);
  if (tax > 0) lines.push([`Tax (${toNumber(doc.tax)}%)`, show(tax)]);
  lines.push(...paymentSummary(doc));

  need(lines.length * 18 + 16);
  y += 6;
  const totalsX = right - 250;
  for (const [label, value, grand] of lines) {
    const style = grand ? { size: 13, weight: "bold", color: colors.navy } : {};
    if (grand) {
      rule(totalsX, right, y, 1.5);
      y += 7;
    }
    write(label, totalsX, y, style);
    write(value, right, y, { ...style, align: "right" });
    y += grand ? 22 : 17;
  }

  // Payment options and notes.
  const section = (title, blocks) => {
    y += 16;
    need(50);
    write(title, margin, y, { size: 8, weight: "bold", color: colors.muted });
    y += 15;
    for (const { text, weight } of blocks) {
      for (const line of wrap(text, width - margin * 2, 10, weight)) {
        need(14);
        write(line, margin, y, { weight });
        y += 14;
      }
    }
  };
  const methods = PAYMENT_METHODS.filter((m) => doc.payments?.[m.key]?.enabled);
  if (doc.showPayments && methods.length) {
    section("PAYMENT OPTIONS", methods.flatMap((m) => [
      { text: m.label, weight: "bold" },
      { text: doc.payments[m.key].details },
    ]));
  }
  if (doc.notes?.trim()) section("NOTES", [{ text: doc.notes.trim() }]);

  return pages;
}

const base64Bytes = (base64) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));

// Wraps the page pictures in the smallest PDF that will hold them.
function buildPdf(pages, [width, height]) {
  const encoder = new TextEncoder();
  const chunks = [];
  const offsets = [];
  let size = 0;
  const push = (data) => {
    const bytes = typeof data === "string" ? encoder.encode(data) : data;
    chunks.push(bytes);
    size += bytes.length;
  };
  const object = (id, dictionary, stream) => {
    offsets[id] = size;
    push(`${id} 0 obj\n${dictionary}\n`);
    if (stream) {
      push("stream\n");
      push(stream);
      push("\nendstream\n");
    }
    push("endobj\n");
  };

  // Objects 1 and 2 are the catalog and page list; each page then takes three.
  const pageId = (i) => 3 + i * 3;
  push("%PDF-1.4\n");
  object(1, "<< /Type /Catalog /Pages 2 0 R >>");
  object(2, `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${pageId(i)} 0 R`).join(" ")}] >>`);
  pages.forEach((canvas, i) => {
    const id = pageId(i);
    const picture = base64Bytes(canvas.toDataURL("image/jpeg", 0.92).split(",")[1]);
    const draw = encoder.encode(`q ${width} 0 0 ${height} 0 0 cm /Page Do Q`);
    object(id, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] ` +
      `/Resources << /XObject << /Page ${id + 2} 0 R >> >> /Contents ${id + 1} 0 R >>`);
    object(id + 1, `<< /Length ${draw.length} >>`, draw);
    object(id + 2, `<< /Type /XObject /Subtype /Image /Width ${canvas.width} /Height ${canvas.height} ` +
      `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${picture.length} >>`, picture);
  });

  const table = size;
  const count = offsets.length; // ids start at 1, so this includes the free entry 0
  push(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let id = 1; id < count; id++) push(`${String(offsets[id]).padStart(10, "0")} 00000 n \n`);
  push(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`);

  const pdf = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    pdf.set(chunk, at);
    at += chunk.length;
  }
  return pdf;
}

async function makePdf(doc) {
  // Letter paper in the US and Canada, A4 elsewhere.
  const paper = /-(US|CA)$/.test(navigator.language) ? [612, 792] : [595, 842];
  return buildPdf(drawInvoice(doc, await loadPicture(doc.seller.logo), paper), paper);
}

const pdfName = (doc) => `${(doc.number.trim() || "Invoice").replace(/[\\/:*?"<>|\x00-\x1f]+/g, "-")}.pdf`;

// ---------- Email file with the PDF attached ----------

function toBase64(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

const wrap76 = (text) => text.replace(/.{76}/g, "$&\r\n");

// Email headers are plain ASCII, so anything else is encoded in short pieces.
function headerText(value) {
  const text = value.replace(/[\r\n]+/g, " ");
  if (/^[\x20-\x7e]*$/.test(text)) return text;
  const pieces = [""];
  for (const char of text) {
    if ([...pieces.at(-1)].length >= 10) pieces.push("");
    pieces[pieces.length - 1] += char;
  }
  return pieces.map((p) => `=?UTF-8?B?${toBase64(new TextEncoder().encode(p))}?=`).join("\r\n ");
}

// "X-Unsent" tells Outlook to open the file as a message still waiting to be sent.
function buildEml({ to, subject, body, pdf, filename }) {
  const boundary = `invoice-${Date.now().toString(36)}`;
  const ascii = filename.replace(/[^\x20-\x7e]|"/g, "_");
  return [
    "X-Unsent: 1",
    `To: ${to.replace(/[\r\n]+/g, " ")}`,
    `Subject: ${headerText(subject)}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "",
    wrap76(toBase64(new TextEncoder().encode(body.replace(/\r?\n/g, "\r\n")))),
    `--${boundary}`,
    `Content-Type: application/pdf; name="${ascii}"`,
    "Content-Transfer-Encoding: base64",
    `Content-Disposition: attachment; filename="${ascii}"`,
    "",
    wrap76(toBase64(pdf)),
    `--${boundary}--`,
    "",
  ].join("\r\n");
}

function download(filename, data, type) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  el("a", { href: url, download: filename }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
