/**
 * Zero-dependency minimal XLSX writer & reader tailored for Inovance iFA HMI ExImport (.xlsx).
 * Uses Node.js built-in `zlib` + standard OOXML (Sheet "变量" matching VariableExImport.json).
 */

import zlib from "node:zlib";
import { readZipEntries } from "./disk-reader.mjs";
import { escapeXml, parseXml } from "./plcopenxml.mjs";

// Exact 24 columns from <iFA_INSTALL_DIR>\Bin\Config\ExImport\VariableExImport.json
export const HMI_VAR_COLUMNS = [
  { key: "name", header: "名称", defaultVal: "" },
  { key: "dataType", header: "数据类型", defaultVal: "INT" },
  { key: "linkerName", header: "连接", defaultVal: "" },
  { key: "deviceName", header: "设备名称", defaultVal: "" },
  { key: "referVariableName", header: "引用变量", defaultVal: "" },
  { key: "address", header: "地址", defaultVal: "" },
  { key: "addressMode", header: "访问模式", defaultVal: "" },
  { key: "sampleCycle", header: "采集周期", defaultVal: "1s" },
  { key: "description", header: "描述", defaultVal: "" },
  { key: "len", header: "长度", defaultVal: "2" },
  { key: "alarmGroup", header: "报警组", defaultVal: "" },
  { key: "byteChange", header: "高低字节交换", defaultVal: "FALSE" },
  { key: "high", header: "量程上限", defaultVal: "" },
  { key: "low", header: "量程下限", defaultVal: "" },
  { key: "isConstantHighRange", header: "是常量量程上限", defaultVal: "TRUE" },
  { key: "isConstantLowRange", header: "是常量量程下限", defaultVal: "TRUE" },
  { key: "isEnableLinearTrans", header: "启用线性转换", defaultVal: "FALSE" },
  { key: "plcStart", header: "PLC起始值", defaultVal: "0" },
  { key: "plcEnd", header: "PLC结束值", defaultVal: "10" },
  { key: "hmiStart", header: "HMI起始值", defaultVal: "0" },
  { key: "hmiEnd", header: "HMI结束值", defaultVal: "100" },
  { key: "initialValue", header: "初始值", defaultVal: "" },
  { key: "isHoldOfPowerDown", header: "内部变量的保持", defaultVal: "FALSE" },
  { key: "srcDataTypeVersionGuid", header: "引用类型唯一标识", defaultVal: "" },
];

// Standard CRC32 table for ZIP generation
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * Create a standard ZIP Buffer from `{ name: string, data: Buffer | string }[]`.
 */
export function buildZipBuffer(files) {
  const localParts = [];
  const cdParts = [];
  let offset = 0;

  for (const f of files) {
    const nameBuf = Buffer.from(f.name, "utf8");
    const rawBuf = Buffer.isBuffer(f.data) ? f.data : Buffer.from(String(f.data), "utf8");
    const compBuf = zlib.deflateRawSync(rawBuf);
    const crc = crc32(rawBuf);

    // Local File Header (30 bytes + name)
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4); // version needed
    lh.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    lh.writeUInt16LE(8, 8); // deflate
    lh.writeUInt16LE(0, 10);
    lh.writeUInt16LE(0, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(compBuf.length, 18);
    lh.writeUInt32LE(rawBuf.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);

    localParts.push(lh, nameBuf, compBuf);

    // Central Directory Header (46 bytes + name)
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt16LE(0, 12);
    cd.writeUInt16LE(0, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(compBuf.length, 20);
    cd.writeUInt32LE(rawBuf.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE(0, 38);
    cd.writeUInt32LE(offset, 42);

    cdParts.push(cd, nameBuf);
    offset += lh.length + nameBuf.length + compBuf.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

function colIndexToLetters(idx) {
  let s = "";
  let n = idx + 1;
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function colLettersToIndex(letters) {
  let n = 0;
  for (let i = 0; i < letters.length; i++) {
    n = n * 26 + (letters.charCodeAt(i) - 64);
  }
  return n - 1;
}

/**
 * Generate a standard `.xlsx` Buffer with a single sheet `sheetName` and 2D string rows.
 */
export function buildXlsxBuffer(sheetName, rows) {
  const sharedStrings = [];
  const ssMap = new Map();
  const intern = (val) => {
    const s = String(val ?? "");
    if (!ssMap.has(s)) {
      ssMap.set(s, sharedStrings.length);
      sharedStrings.push(s);
    }
    return ssMap.get(s);
  };

  const rowXmls = rows.map((row, rIdx) => {
    const rNum = rIdx + 1;
    const cells = row
      .map((val, cIdx) => {
        const s = String(val ?? "");
        if (s === "") return "";
        const ref = `${colIndexToLetters(cIdx)}${rNum}`;
        const si = intern(s);
        return `<c r="${ref}" t="s"><v>${si}</v></c>`;
      })
      .filter(Boolean)
      .join("");
    return `<row r="${rNum}">${cells}</row>`;
  });

  const ssXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${sharedStrings.length}" uniqueCount="${sharedStrings.length}">` +
    sharedStrings.map((s) => `<si><t xml:space="preserve">${escapeXml(s)}</t></si>`).join("") +
    `</sst>`;

  const sheetXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<sheetData>${rowXmls.join("")}</sheetData></worksheet>`;

  const workbookXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<sheets><sheet name="${escapeXml(sheetName)}" sheetId="1" r:id="rId1"/></sheets></workbook>`;

  const wbRelsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>` +
    `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>` +
    `</Relationships>`;

  const rootRelsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
    `</Relationships>`;

  const contentTypesXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
    `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
    `<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>` +
    `</Types>`;

  return buildZipBuffer([
    { name: "[Content_Types].xml", data: contentTypesXml },
    { name: "_rels/.rels", data: rootRelsXml },
    { name: "xl/workbook.xml", data: workbookXml },
    { name: "xl/_rels/workbook.xml.rels", data: wbRelsXml },
    { name: "xl/worksheets/sheet1.xml", data: sheetXml },
    { name: "xl/sharedStrings.xml", data: ssXml },
  ]);
}

/**
 * Build an Inovance iFA HMI Variable Table `.xlsx` Buffer from an array of variable objects.
 */
export function buildHmiVariablesXlsx(variables) {
  const headerRow = HMI_VAR_COLUMNS.map((c) => c.header);
  const dataRows = (variables || []).map((v) =>
    HMI_VAR_COLUMNS.map((col) => {
      const raw = v[col.key] ?? v[col.header];
      if (raw !== undefined && raw !== null) return String(raw);
      return col.defaultVal;
    })
  );
  return buildXlsxBuffer("变量", [headerRow, ...dataRows]);
}

/**
 * Parse a standard `.xlsx` Buffer into `{ headers, rows }` (objects keyed by header).
 */
export function parseXlsxBuffer(buf) {
  const entries = readZipEntries(buf);
  const byName = new Map(entries.map((e) => [e.name.replace(/\\/g, "/"), e.data.toString("utf8")]));

  // Shared strings
  const shared = [];
  const ssText = byName.get("xl/sharedStrings.xml");
  if (ssText) {
    const ssDom = parseXml(ssText);
    for (const si of ssDom.children) {
      if (si.local !== "si") continue;
      let combined = "";
      const collect = (n) => {
        if (n.local === "t") combined += n.text;
        for (const ch of n.children) collect(ch);
      };
      collect(si);
      shared.push(combined);
    }
  }

  const sheetKey = [...byName.keys()].find((k) => k.startsWith("xl/worksheets/sheet") && k.endsWith(".xml"));
  if (!sheetKey) throw new Error("XLSX 中未找到 worksheet XML");
  const shDom = parseXml(byName.get(sheetKey));
  const sheetData = shDom.children.find((c) => c.local === "sheetData");
  if (!sheetData) return { headers: [], rows: [] };

  const matrix = [];
  for (const rowNode of sheetData.children) {
    if (rowNode.local !== "row") continue;
    const rowArr = [];
    for (const cNode of rowNode.children) {
      if (cNode.local !== "c") continue;
      const ref = cNode.attrs.r || "";
      const colM = ref.match(/^([A-Z]+)/i);
      const cIdx = colM ? colLettersToIndex(colM[1].toUpperCase()) : rowArr.length;
      const t = cNode.attrs.t || "";
      let val = "";
      const vNode = cNode.children.find((x) => x.local === "v");
      const isNode = cNode.children.find((x) => x.local === "is");
      if (t === "s" && vNode) {
        val = shared[parseInt(vNode.text, 10)] ?? "";
      } else if (t === "inlineStr" && isNode) {
        const tNode = isNode.children.find((x) => x.local === "t");
        val = tNode ? tNode.text : isNode.text;
      } else if (vNode) {
        val = vNode.text;
      }
      rowArr[cIdx] = val;
    }
    matrix.push(rowArr);
  }

  if (matrix.length === 0) return { headers: [], rows: [] };
  const headers = matrix[0].map((h) => String(h || "").trim());
  const rows = [];
  for (let r = 1; r < matrix.length; r++) {
    const arr = matrix[r];
    if (!arr || arr.every((v) => !v)) continue;
    const obj = {};
    for (let c = 0; c < headers.length; c++) {
      if (headers[c]) obj[headers[c]] = arr[c] ?? "";
    }
    rows.push(obj);
  }
  return { headers, rows };
}
