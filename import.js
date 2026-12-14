// Reads items, buyers and sellers from an Excel (.xlsx) or CSV file, entirely in the browser.

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_ROWS = 5000;

// An .xlsx file is a zip of XML files. Returns a function that reads one of them as text.
function openZip(buffer) {
  const view = new DataView(buffer);
  const decode = (start, length) => new TextDecoder().decode(new Uint8Array(buffer, start, length));

  // The list of files is found through a record at the very end.
  let end = buffer.byteLength - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error("not a zip file");

  const files = new Map();
  let at = view.getUint32(end + 16, true);
  for (let i = view.getUint16(end + 10, true); i > 0; i--) {
    const nameLength = view.getUint16(at + 28, true);
    files.set(decode(at + 46, nameLength), {
      method: view.getUint16(at + 10, true),
      size: view.getUint32(at + 20, true),
      local: view.getUint32(at + 42, true),
    });
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }

  return async (name) => {
    const file = files.get(name);
    if (!file) return "";
    const start = file.local + 30 + view.getUint16(file.local + 26, true) + view.getUint16(file.local + 28, true);
    if (file.method === 0) return decode(start, file.size);
    const stream = new Blob([new Uint8Array(buffer, start, file.size)]).stream()
      .pipeThrough(new DecompressionStream("deflate-raw"));
    return new Response(stream).text();
  };
}

const parseXml = (xml) => new DOMParser().parseFromString(xml, "application/xml");
const tags = (node, name) => [...node.getElementsByTagNameNS("*", name)];

// "A" -> 0, "B" -> 1, "AA" -> 26
const columnIndex = (ref) =>
  [...ref.match(/^[A-Z]*/)[0]].reduce((n, letter) => n * 26 + letter.charCodeAt(0) - 64, 0) - 1;

// The first sheet as rows of text.
async function readXlsx(buffer) {
  const read = openZip(buffer);
  const sheet = tags(parseXml(await read("xl/workbook.xml")), "sheet")[0];
  const relation = sheet?.getAttribute("r:id");
  const target = tags(parseXml(await read("xl/_rels/workbook.xml.rels")), "Relationship")
    .find((r) => r.getAttribute("Id") === relation)?.getAttribute("Target");
  if (!target) throw new Error("no sheet");
  const path = target.startsWith("/") ? target.slice(1) : `xl/${target}`;

  // Most text is stored once in a shared table and referred to by number.
  const textOf = (node) =>
    tags(node, "t").filter((t) => t.parentNode.localName !== "rPh").map((t) => t.textContent).join("");
  const shared = tags(parseXml(await read("xl/sharedStrings.xml")), "si").map(textOf);

  return tags(parseXml(await read(path)), "row").slice(0, MAX_ROWS).map((row) => {
    const cells = [];
    tags(row, "c").forEach((cell, i) => {
      const ref = cell.getAttribute("r");
      const column = ref ? columnIndex(ref) : i;
      const type = cell.getAttribute("t");
      const value = tags(cell, "v")[0]?.textContent ?? "";
      if (type === "s") cells[column] = shared[Number(value)] ?? "";
      else if (type === "inlineStr") cells[column] = textOf(cell);
      else cells[column] = type === "e" ? "" : value;
    });
    return cells;
  });
}

function readCsv(content) {
  const text = content.replace(/^﻿/, "");
  const firstLine = text.split("\n", 1)[0];
  const separator = [",", ";", "\t"].reduce((best, s) =>
    firstLine.split(s).length > firstLine.split(best).length ? s : best);

  const rows = [[]];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char !== '"') cell += char;
      else if (text[i + 1] === '"') cell += text[++i];
      else quoted = false;
    } else if (char === '"' && !cell) quoted = true;
    else if (char === separator || char === "\n") {
      rows.at(-1).push(cell);
      cell = "";
      if (char === "\n") rows.push([]);
    } else if (char !== "\r") cell += char;
  }
  rows.at(-1).push(cell);
  return rows.slice(0, MAX_ROWS);
}

// "$1,250.00" -> "1250", "1.250,50" -> "1250.5", anything unreadable -> ""
function cleanPrice(value) {
  let text = String(value ?? "").replace(/[^\d.,-]/g, "");
  if (/,\d{1,2}$/.test(text)) text = text.replace(/\./g, "").replace(",", ".");
  else text = text.replace(/,/g, "");
  const number = Number(text);
  return text && number >= 0 ? String(Math.round(number * 1e6) / 1e6) : "";
}

// Uses the column headings if there are any, otherwise column A is the item and B the price.
function rowsToItems(rows) {
  const clean = rows.map((row) => Array.from(row, (cell) => String(cell ?? "").trim()));
  const find = (row, pattern) => row.findIndex((cell) => pattern.test(cell));
  const nameHeading = /^(item|service|description|product|name)/i;

  let start = 0;
  let nameColumn = 0;
  let priceColumn = 1;
  const header = clean.slice(0, 10).findIndex((row) => find(row, nameHeading) >= 0 && find(row, /price|rate|cost|amount/i) >= 0);
  const titleOnly = header < 0 ? clean.slice(0, 1).findIndex((row) => find(row, nameHeading) >= 0) : -1;
  if (header >= 0) {
    const row = clean[header];
    start = header + 1;
    nameColumn = [/^description/i, nameHeading].map((p) => find(row, p)).find((i) => i >= 0);
    priceColumn = [/price|rate|cost/i, /amount/i].map((p) => find(row, p)).find((i) => i >= 0);
  } else if (titleOnly >= 0) {
    start = 1;
    nameColumn = find(clean[0], nameHeading);
    priceColumn = -1;
  }

  // One entry per name; a later row wins.
  const items = new Map();
  for (const row of clean.slice(start)) {
    const description = row[nameColumn];
    if (description) items.set(description.toLowerCase(), { description, price: cleanPrice(row[priceColumn]) });
  }
  return [...items.values()];
}

// Buyers and sellers: headings if there are any, otherwise Name, Email, Address, Phone.
function rowsToParties(rows) {
  const clean = rows.map((row) => Array.from(row, (cell) => String(cell ?? "").trim()));
  const nameHeading = /^(name|company|customer|client|buyer|seller|business)/i;
  const headings = {
    email: /e-?mail/i,
    address: /address|street/i,
    city: /^(city|town)/i,
    region: /^(state|province|county|region)/i,
    postcode: /^(zip|postal|post ?code)/i,
    phone: /phone|^tel|mobile/i,
  };
  const find = (row, pattern) => row.findIndex((cell) => pattern.test(cell));

  // A heading row has a name column, or at least two other known columns.
  const header = clean.slice(0, 10).findIndex((row) =>
    find(row, nameHeading) >= 0 &&
    (row.filter(Boolean).length === 1 || Object.values(headings).some((p) => find(row, p) >= 0)));
  let columns = { name: 0, email: 1, address: 2, phone: 3 };
  if (header >= 0) {
    const row = clean[header];
    // "Email address" is an email column, not the street address.
    const columnFor = ([key, pattern]) =>
      [key, row.findIndex((cell) => pattern.test(cell) && (key === "email" || !headings.email.test(cell)))];
    columns = { name: find(row, nameHeading), ...Object.fromEntries(Object.entries(headings).map(columnFor)) };
  }

  const parties = new Map();
  for (const row of clean.slice(header + 1)) {
    const cell = (key) => row[columns[key]] ?? "";
    const name = cell("name");
    if (!name) continue;
    const town = [cell("city"), [cell("region"), cell("postcode")].filter(Boolean).join(" ")].filter(Boolean).join(", ");
    parties.set(name.toLowerCase(), {
      name,
      email: cell("email"),
      address: [cell("address"), town].filter(Boolean).join("\n"),
      phone: cell("phone"),
    });
  }
  return [...parties.values()];
}

// ---------- Sample file ----------

const PARTY_HEADINGS = ["Name", "Email", "Address", "Phone"];
const SAMPLES = {
  item: {
    file: "sample-items.xlsx", sheet: "Items", widths: [32, 12],
    rows: [
      ["Item", "Price"],
      ["Lawn mowing", 45],
      ["Gutter cleaning", 120],
      ["Consulting (per hour)", 80],
      ["Replacement filter", 19.99],
    ],
  },
  buyer: {
    file: "sample-clients.xlsx", sheet: "Clients", widths: [28, 28, 40, 18],
    rows: [
      PARTY_HEADINGS,
      ["Example Customer LLC", "accounts@example.com", "100 Main St, Springfield, IL 62701", "(217) 555-0100"],
      ["Jane Example", "jane@example.com", "25 Oak Ave, Madison, WI 53703", "(608) 555-0125"],
    ],
  },
  seller: {
    file: "sample-my-business.xlsx", sheet: "My Business", widths: [28, 28, 40, 18],
    rows: [
      PARTY_HEADINGS,
      ["Example Services Co.", "billing@example.com", "48 Market St, Madison, WI 53703", "(608) 555-0150"],
    ],
  },
};

function crc32(bytes) {
  let crc = -1;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ -1) >>> 0;
}

// Packs text files into an uncompressed zip.
function makeZip(files) {
  const body = [];
  const directory = [];
  let offset = 0;
  const header = (size, fields) => {
    const view = new DataView(new ArrayBuffer(size));
    for (const [at, value, bytes] of fields) view[bytes === 4 ? "setUint32" : "setUint16"](at, value, true);
    return new Uint8Array(view.buffer);
  };
  for (const [path, content] of Object.entries(files)) {
    const name = new TextEncoder().encode(path);
    const data = new TextEncoder().encode(content);
    const crc = crc32(data);
    const local = header(30, [[0, 0x04034b50, 4], [4, 20], [12, 33], [14, crc, 4], [18, data.length, 4], [22, data.length, 4], [26, name.length]]);
    directory.push(
      header(46, [[0, 0x02014b50, 4], [4, 20], [6, 20], [14, 33], [16, crc, 4], [20, data.length, 4], [24, data.length, 4], [28, name.length], [42, offset, 4]]),
      name);
    body.push(local, name, data);
    offset += local.length + name.length + data.length;
  }
  const size = directory.reduce((sum, part) => sum + part.length, 0);
  const count = Object.keys(files).length;
  const end = header(22, [[0, 0x06054b50, 4], [8, count], [10, count], [12, size, 4], [16, offset, 4]]);
  return new Blob([...body, ...directory, end], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}

// A small workbook showing the layout the upload expects.
function sampleWorkbook({ sheet, widths, rows: data }) {
  const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const office = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const pack = "http://schemas.openxmlformats.org/package/2006";
  const type = "application/vnd.openxmlformats-officedocument.spreadsheetml";
  const rows = data.map((row) => `<row>${row.map((value) =>
    typeof value === "number" ? `<c><v>${value}</v></c>` : `<c t="inlineStr"><is><t>${value}</t></is></c>`).join("")}</row>`);

  return makeZip({
    "[Content_Types].xml": `<Types xmlns="${pack}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${type}.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${type}.worksheet+xml"/></Types>`,
    "_rels/.rels": `<Relationships xmlns="${pack}/relationships"><Relationship Id="rId1" Type="${office}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<workbook xmlns="${main}" xmlns:r="${office}"><sheets><sheet name="${sheet}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships xmlns="${pack}/relationships"><Relationship Id="rId1" Type="${office}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${main}"><cols>${widths.map((width, i) => `<col min="${i + 1}" max="${i + 1}" width="${width}" customWidth="1"/>`).join("")}</cols><sheetData>${rows.join("")}</sheetData></worksheet>`,
  });
}

async function readRows(file) {
  if (file.size > MAX_FILE_BYTES) throw new Error("too large");
  if (/\.(csv|txt)$/i.test(file.name)) return readCsv(await file.text());
  return readXlsx(await file.arrayBuffer());
}
