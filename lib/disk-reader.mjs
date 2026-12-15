/**
 * Zero-dependency disk reader for Inovance iFA Evolution PLC projects.
 * Reads `PLC/<deviceGuid>/ProjectSummaryInfo.json` (ZIP -> UTF-8 JSON) in <5ms without UI.
 */

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

/**
 * Extract the first entry (or named entry) from a standard ZIP buffer using Central Directory.
 * @param {Buffer} buf
 * @returns {{ name: string, data: Buffer }[]}
 */
export function readZipEntries(buf) {
  // Locate End of Central Directory (EOCD) signature: 0x06054b50
  let eocdPos = -1;
  const minPos = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minPos; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdPos = i;
      break;
    }
  }
  if (eocdPos < 0) {
    throw new Error("Invalid ZIP archive: EOCD signature not found");
  }

  const totalEntries = buf.readUInt16LE(eocdPos + 10);
  const cdOffset = buf.readUInt32LE(eocdPos + 16);

  const entries = [];
  let pos = cdOffset;
  for (let idx = 0; idx < totalEntries; idx++) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) {
      throw new Error(`Invalid ZIP central directory header at ${pos}`);
    }
    const method = buf.readUInt16LE(pos + 10);
    const compSize = buf.readUInt32LE(pos + 20);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localHeaderOffset = buf.readUInt32LE(pos + 42);
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString("utf8");

    // Read local file header to find exact payload offset
    if (buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new Error(`Invalid ZIP local header at ${localHeaderOffset}`);
    }
    const lhNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const lhExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
    const rawSlice = buf.subarray(dataStart, dataStart + compSize);

    let data;
    if (method === 0) {
      data = Buffer.from(rawSlice);
    } else if (method === 8) {
      data = zlib.inflateRawSync(rawSlice);
    } else {
      throw new Error(`Unsupported ZIP compression method ${method} for ${name}`);
    }
    entries.push({ name, data });
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

/**
 * Resolve project root folder from either a `.fasln` file path or project directory.
 * @param {string} projectPath
 */
export function resolveProjectDir(projectPath) {
  if (!projectPath) throw new Error("projectPath is required");
  const abs = path.resolve(projectPath);
  if (!fs.existsSync(abs)) {
    throw new Error(`Project path does not exist: ${abs}`);
  }
  const stat = fs.statSync(abs);
  if (stat.isFile()) {
    return path.dirname(abs);
  }
  // If directory contains a single subfolder with a .fasln file, unwrap it
  const entries = fs.readdirSync(abs, { withFileTypes: true });
  if (entries.some((e) => e.isFile() && e.name.toLowerCase().endsWith(".fasln"))) {
    return abs;
  }
  for (const e of entries) {
    if (e.isDirectory()) {
      const sub = path.join(abs, e.name);
      const subEntries = fs.readdirSync(sub);
      if (subEntries.some((f) => f.toLowerCase().endsWith(".fasln"))) {
        return sub;
      }
    }
  }
  return abs;
}

/**
 * Load all PLC device trees directly from disk (`PLC/<guid>/ProjectSummaryInfo.json`).
 * @param {string} projectPath
 * @param {{ typeFilter?: string, nameContains?: string, maxNodes?: number }} [opts]
 */
export function readProjectTreeFromDisk(projectPath, opts = {}) {
  const projDir = resolveProjectDir(projectPath);
  const plcDir = path.join(projDir, "PLC");
  if (!fs.existsSync(plcDir)) {
    return {
      projectDir: projDir,
      hasPlc: false,
      devices: [],
      message: "工程目录下暂无 PLC 文件夹（可能为空白工程尚未添加 PLC 设备）。",
    };
  }

  const devices = [];
  const subdirs = fs.readdirSync(plcDir, { withFileTypes: true }).filter((d) => d.isDirectory());

  for (const d of subdirs) {
    const psiPath = path.join(plcDir, d.name, "ProjectSummaryInfo.json");
    if (!fs.existsSync(psiPath)) continue;

    const buf = fs.readFileSync(psiPath);
    let jsonText;
    if (buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b) {
      const zipEntries = readZipEntries(buf);
      jsonText = zipEntries[0].data.toString("utf8");
    } else {
      jsonText = buf.toString("utf8");
    }
    const rawTree = JSON.parse(jsonText);

    const flatNodes = [];
    const typeCounts = {};

    const walk = (node, parentPath) => {
      const name = node.ObjName || "";
      const type = node.ObjType || "";
      const desc = node.ObjTypeDescription || "";
      const curPath = parentPath ? `${parentPath}/${name}` : name;
      typeCounts[type] = (typeCounts[type] || 0) + 1;

      flatNodes.push({
        name,
        type,
        description: desc,
        path: curPath,
        guid: node.ObjGuid || "",
        modifyTime: node.ObjModifyTime || "",
        compileTime: node.ObjCompileTime || "",
      });

      for (const child of node.Children || []) {
        walk(child, curPath);
      }
    };

    walk(rawTree, "");

    let filtered = flatNodes;
    if (opts.typeFilter) {
      const tf = opts.typeFilter.toLowerCase();
      filtered = filtered.filter(
        (n) => n.type.toLowerCase().includes(tf) || n.description.toLowerCase().includes(tf)
      );
    }
    if (opts.nameContains) {
      const nc = opts.nameContains.toLowerCase();
      filtered = filtered.filter(
        (n) => n.name.toLowerCase().includes(nc) || n.path.toLowerCase().includes(nc)
      );
    }
    const maxNodes = opts.maxNodes || 300;
    const truncated = filtered.length > maxNodes;
    if (truncated) {
      filtered = filtered.slice(0, maxNodes);
    }

    devices.push({
      deviceName: rawTree.DeviceName || rawTree.ObjName || d.name,
      deviceGuid: rawTree.DeviceId || d.name,
      description: rawTree.ObjTypeDescription || "",
      modifyTime: rawTree.ObjModifyTime || "",
      compileTime: rawTree.ObjCompileTime || "",
      totalNodes: flatNodes.length,
      typeCounts,
      matchedCount: filtered.length,
      truncated,
      nodes: filtered,
    });
  }

  return {
    projectDir: projDir,
    hasPlc: devices.length > 0,
    devices,
  };
}
