#!/usr/bin/env node
/**
 * iFA-MCP Server v2.0.0 — Inovance iFA Evolution (V1.5+) Model Context Protocol Server
 *
 * Zero-dependency Node.js ESM (Node >= 18) speaking MCP JSON-RPC 2.0 over stdio.
 * 36 Tools covering full PLC + HMI engineering workflow:
 *   1) Project & Device Bootstrap: launch, status, save, dialogs, add_device (PLC/HMI/PC)
 *   2) Millisecond Disk Tree + Full PLCopenXML v2.01 Read/Search:
 *      POU (PRG/FB/FUN), Action, Method, Property, GVL, DUT, Task, Axis, Hardware
 *   3) Full PLCopenXML v2.01 Write + Atomic Multi-Object Bundle:
 *      POU, GVL, DUT, Action, Method, Property, Task scheduling, Atomic Bundle
 *   4) Compile / Rebuild / Diagnostics / IO Mapping Export / PC Simulation Control
 *   5) HMI Automation: tree inspection, add screen/script, sync PLC vars, .xlsx variable table export/import, HMI compile
 */

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import { readProjectTreeFromDisk } from "../lib/disk-reader.mjs";
import {
  parsePlcOpenXml,
  renderPouAsSt,
  renderActionAsSt,
  renderMethodAsSt,
  renderPropertyAsSt,
  renderGvlAsSt,
  renderDutAsSt,
  buildPouXml,
  buildGvlXml,
  buildDutXml,
  buildActionXml,
  buildMethodXml,
  buildPropertyXml,
  buildTaskXml,
  buildBundleXml,
  buildActionFragment,
  buildMethodFragment,
  buildPropertyFragment,
  extractRawPouContextFromXml,
  buildPouMemberUpsertXml,
  stableGuid,
} from "../lib/plcopenxml.mjs";
import { buildHmiVariablesXlsx, parseXlsxBuffer } from "../lib/xlsx-mini.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PACK_DIR = path.resolve(__dirname, "..");
const BRIDGE_PS1 = path.join(PACK_DIR, "tools", "ifa-bridge.ps1");
const RULES_FILE = process.env.IFA_RULES_FILE || path.join(PACK_DIR, "IRON-RULES.md");
function detectDefaultIfaExe() {
  if (process.env.IFA_EXE_PATH) return process.env.IFA_EXE_PATH;
  const candidates = [
    "C:\\Program Files\\Inovance\\iFA Evolution\\Bin\\iFA.exe",
    "C:\\Program Files (x86)\\Inovance\\iFA Evolution\\Bin\\iFA.exe",
    "C:\\Inovance\\iFA Evolution\\Bin\\iFA.exe",
    "D:\\Inovance\\iFA Evolution\\Bin\\iFA.exe",
    "E:\\Inovance\\iFA Evolution\\Bin\\iFA.exe",
    "C:\\Program Files\\Inovance\\iFA Evolution\\iFA.exe",
    "C:\\Program Files (x86)\\Inovance\\iFA Evolution\\iFA.exe",
    "C:\\Inovance\\iFA Evolution\\iFA.exe",
    "D:\\Inovance\\iFA Evolution\\iFA.exe",
    "E:\\Inovance\\iFA Evolution\\iFA.exe",
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return candidates[0];
}
const DEFAULT_IFA_EXE = detectDefaultIfaExe();
const CACHE_DIR = path.join(os.tmpdir(), "ifa-mcp-cache");

fs.mkdirSync(CACHE_DIR, { recursive: true });

function loadRulesText() {
  try {
    return fs.readFileSync(RULES_FILE, "utf8");
  } catch {
    return "安全铁律：严禁自动下载到真机 PLC；写代码默认仅勾选“编程”不动硬件与轴；每次写入后必须调用 ifa_compile 验证。";
  }
}

// =============================================================================
// Serialized PowerShell Bridge Runner (UTF-8 JSON IPC — safe for Chinese paths)
// =============================================================================

let bridgeQueue = Promise.resolve();

function asArray(v) {
  if (Array.isArray(v)) return v;
  if (v === null || v === undefined) return [];
  return [v];
}

function normalizeBridgeResult(res) {
  if (!res || typeof res !== "object") return res;
  for (const key of [
    "messages",
    "precheck",
    "output",
    "outputLog",
    "visibleNodes",
    "addedNodes",
    "modalDialogs",
    "dialogs",
    "dismissed",
    "dialogTexts",
    "dialogButtons",
    "scopeNodes",
    "exportedTables",
  ]) {
    if (key in res) res[key] = asArray(res[key]);
  }
  if (res.compile && typeof res.compile === "object") {
    normalizeBridgeResult(res.compile);
  }
  return res;
}

function runBridge(payload, timeoutMs = 120000) {
  const exec = () =>
    new Promise((resolve, reject) => {
      const id = crypto.randomBytes(6).toString("hex");
      const reqPath = path.join(CACHE_DIR, `req_${id}.json`);
      const resPath = path.join(CACHE_DIR, `res_${id}.json`);
      fs.writeFileSync(reqPath, JSON.stringify(payload, null, 2), "utf8");

      const child = spawn(
        "powershell.exe",
        [
          "-STA",
          "-NoProfile",
          "-ExecutionPolicy",
          "Bypass",
          "-File",
          BRIDGE_PS1,
          "-RequestFile",
          reqPath,
          "-ResponseFile",
          resPath,
        ],
        { windowsHide: true }
      );

      let stderr = "";
      let stdout = "";
      child.stdout.on("data", (d) => (stdout += d.toString("utf8")));
      child.stderr.on("data", (d) => (stderr += d.toString("utf8")));

      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {}
        cleanup();
        reject(new Error(`ifa-bridge 超时（>${timeoutMs}ms），action=${payload.action}`));
      }, timeoutMs);

      const cleanup = () => {
        clearTimeout(timer);
        try {
          fs.unlinkSync(reqPath);
        } catch {}
        try {
          fs.unlinkSync(resPath);
        } catch {}
      };

      child.on("error", (err) => {
        cleanup();
        reject(err);
      });

      child.on("close", (code) => {
        let parsed = null;
        if (fs.existsSync(resPath)) {
          try {
            parsed = JSON.parse(fs.readFileSync(resPath, "utf8"));
          } catch (e) {
            cleanup();
            reject(new Error(`解析 bridge 响应失败: ${e.message}`));
            return;
          }
        }
        cleanup();
        if (parsed && parsed.ok) {
          resolve(normalizeBridgeResult(parsed));
        } else if (parsed && parsed.error) {
          reject(new Error(parsed.error));
        } else {
          reject(new Error(`ifa-bridge 异常退出 (code=${code}): ${(stderr || stdout).trim()}`));
        }
      });
    });

  const next = bridgeQueue.then(exec, exec);
  bridgeQueue = next.catch(() => {});
  return next;
}

// =============================================================================
// In-Memory XML Export Cache & Project Context Auto-Resolver
// =============================================================================

let xmlCache = {
  xmlPath: "",
  projectPath: "",
  device: "",
  scope: "", // "programming" | "full"
  exportedAt: 0,
  parsed: null,
};

let lastKnownProjectPath = "";
// Remember recently written POUs so immediate follow-up write_action/method/property resolves parent GUID/path even before save
const recentPouMeta = new Map();

function invalidateXmlCache() {
  xmlCache.parsed = null;
  xmlCache.exportedAt = 0;
  xmlCache.scope = "";
}

function cleanDeviceShortName(raw) {
  if (!raw) return "Device";
  return String(raw).split("[")[0].trim() || "Device";
}

function mapDiskPouTypeToXmlType(diskType) {
  const t = String(diskType || "");
  if (t.includes("FunctionBlock") || t === "FB") return "Logic_FB";
  if (t.includes("Function_") || t === "FUN") return "Logic_FUN";
  return "Logic_PRG";
}

function mapPouTypeToXmlType(pouType) {
  const t = String(pouType || "").toLowerCase();
  if (t === "functionblock" || t === "fb") return "Logic_FB";
  if (t === "function" || t === "fun") return "Logic_FUN";
  return "Logic_PRG";
}

function rememberPouMeta({ name, pouType, folderPath, deviceName, objectGuid }) {
  if (!name) return;
  const devShort = cleanDeviceShortName(deviceName);
  const xmlType = mapPouTypeToXmlType(pouType);
  const fp = folderPath || "";
  const guid = objectGuid || stableGuid(`leaf:${devShort}:${fp}::${xmlType}:${name}`);
  recentPouMeta.set(name.toLowerCase(), {
    name,
    parentType: xmlType,
    folderPath: fp,
    parentGuid: guid,
    deviceName: devShort,
  });
}

async function getCurrentProjectPath() {
  if (xmlCache.projectPath) return xmlCache.projectPath;
  if (lastKnownProjectPath) return lastKnownProjectPath;
  if (process.env.IFA_PROJECT_PATH) return process.env.IFA_PROJECT_PATH;
  try {
    const st = await runBridge({ action: "status" });
    if (st.running && st.projectPath) {
      lastKnownProjectPath = st.projectPath;
      return st.projectPath;
    }
  } catch {}
  return "";
}

/**
 * Resolve real project GUIDs (`deviceGuid`, `progGuid`, `taskMgrGuid`) and optional parent POU metadata
 * from `ProjectSummaryInfo.json` (5ms disk read), `xmlCache`, and `recentPouMeta`.
 */
async function resolveProjectContext({ deviceName = "", parentPou = "", folderPath = "", parentType = "" } = {}) {
  const ctx = {
    deviceName: cleanDeviceShortName(deviceName),
    deviceGuid: "",
    progGuid: "",
    taskMgrGuid: "",
    folderPath: folderPath || "",
    parentType: parentType || "",
    parentGuid: "",
  };

  // 1. Fast disk tree lookup (real GUIDs from ProjectSummaryInfo.json)
  const projPath = await getCurrentProjectPath();
  if (projPath) {
    try {
      const tree = readProjectTreeFromDisk(projPath, { maxNodes: 2000 });
      if (tree.hasPlc && tree.devices.length > 0) {
        const dev =
          (deviceName &&
            tree.devices.find((d) => d.deviceName.toLowerCase().includes(cleanDeviceShortName(deviceName).toLowerCase()))) ||
          tree.devices[0];
        ctx.deviceName = dev.deviceName || ctx.deviceName;
        ctx.deviceGuid = dev.deviceGuid || "";
        const progNode = dev.nodes.find((n) => n.type === "ProjectFilterFolder_eProgramming" || n.name === "编程");
        if (progNode) ctx.progGuid = progNode.guid;
        const tmNode = dev.nodes.find((n) => n.type === "TaskManage" || n.name === "任务配置");
        if (tmNode) ctx.taskMgrGuid = tmNode.guid;

        if (parentPou) {
          const target = parentPou.toLowerCase();
          const pouNode = dev.nodes.find(
            (n) => n.name.toLowerCase() === target && n.type.startsWith("POUObject_")
          );
          if (pouNode) {
            ctx.parentGuid = pouNode.guid || "";
            if (!ctx.parentType) ctx.parentType = mapDiskPouTypeToXmlType(pouNode.type);
            if (!ctx.folderPath) {
              // path looks like: Device/编程/FolderA/FolderB/POUName
              const segs = pouNode.path.split("/");
              const progIdx = segs.indexOf("编程");
              if (progIdx >= 0 && segs.length > progIdx + 2) {
                ctx.folderPath = segs.slice(progIdx + 1, -1).join("/");
              }
            }
          }
        }
      }
    } catch {}
  }

  // 2. Fallback to xmlCache if parent POU wasn't saved to disk yet
  if (parentPou && !ctx.parentGuid && xmlCache.parsed) {
    const p = xmlCache.parsed.pous.find((x) => x.name.toLowerCase() === parentPou.toLowerCase());
    if (p) {
      ctx.parentGuid = p.guid || p.objectId || "";
      if (!ctx.parentType) ctx.parentType = mapPouTypeToXmlType(p.pouType);
      if (!ctx.folderPath && p.folderPath) ctx.folderPath = p.folderPath;
    }
  }

  // 3. Fallback to recentPouMeta (POU created in current session before save/export)
  if (parentPou && !ctx.parentGuid) {
    const rec = recentPouMeta.get(parentPou.toLowerCase());
    if (rec) {
      ctx.parentGuid = rec.parentGuid;
      if (!ctx.parentType) ctx.parentType = rec.parentType;
      if (!ctx.folderPath && rec.folderPath) ctx.folderPath = rec.folderPath;
    }
  }

  if (!ctx.parentType) ctx.parentType = "Logic_FB";
  return ctx;
}

async function ensureXmlCache({ deviceName, forceExport = false, exportPath = "", scope = "programming" } = {}) {
  const needFull = scope === "full";
  const cacheSatisfiesScope = !needFull || xmlCache.scope === "full";
  if (
    !forceExport &&
    xmlCache.parsed &&
    cacheSatisfiesScope &&
    (!deviceName || xmlCache.device.includes(deviceName))
  ) {
    return xmlCache;
  }
  const targetPath =
    exportPath ||
    path.join(CACHE_DIR, `export_${scope}_${Date.now()}_${crypto.randomBytes(3).toString("hex")}.xml`);
  const res = await runBridge(
    {
      action: "export_xml",
      deviceName: deviceName || "",
      exportPath: targetPath,
      scopeNode: needFull ? "Device" : "编程",
    },
    180000
  );
  const xmlText = fs.readFileSync(res.exportPath, "utf8");
  const parsed = parsePlcOpenXml(xmlText);
  if (res.projectPath) lastKnownProjectPath = res.projectPath;
  xmlCache = {
    xmlPath: res.exportPath,
    projectPath: res.projectPath || "",
    device: res.device || "",
    scope: needFull ? "full" : "programming",
    exportedAt: Date.now(),
    parsed,
  };
  return xmlCache;
}

async function resolveRawParentPouXml({ deviceName = "", parentPou = "" }) {
  if (!parentPou) return null;
  // First try existing cache; if parentPou is missing (e.g. newly added before export), force a fresh programming export!
  let c = await ensureXmlCache({ deviceName, forceExport: false, scope: "programming" });
  let xmlText = c.xmlPath && fs.existsSync(c.xmlPath) ? fs.readFileSync(c.xmlPath, "utf8") : "";
  let rawCtx = extractRawPouContextFromXml(xmlText, parentPou);
  if (!rawCtx) {
    c = await ensureXmlCache({ deviceName, forceExport: true, scope: "programming" });
    xmlText = c.xmlPath && fs.existsSync(c.xmlPath) ? fs.readFileSync(c.xmlPath, "utf8") : "";
    rawCtx = extractRawPouContextFromXml(xmlText, parentPou);
  }
  return rawCtx;
}

// =============================================================================
// MCP Tool Definitions (36 Tools)
// =============================================================================

const TOOLS = [
  // --- Group A: Session & Device Lifecycle (6) ---
  {
    name: "ifa_rules",
    description: "返回 iFA-MCP 的安全铁律与工作纪律全文（IRON-RULES.md）。",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "ifa_status",
    description: "检查本机 iFA.exe 运行状态、当前打开的 .fasln 工程路径、左侧项目树可见设备（PLC & HMI）、编译/保存按钮状态以及是否存在模态弹窗。",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "ifa_launch",
    description: "启动 iFA Evolution 并可选打开指定 .fasln 工程；若已有 iFA.exe 运行则安全复用（绝不强杀已有进程）。",
    inputSchema: {
      type: "object",
      properties: {
        projectPath: { type: "string", description: "要打开的 .fasln 工程文件路径（可选）" },
        ifaExe: { type: "string", description: "iFA.exe 绝对路径（可选，默认读取 IFA_EXE_PATH 环境变量或自动探测常见安装路径）" },
        timeoutSec: { type: "number", description: "等待工程加载完成超时秒数，默认 50" },
      },
    },
  },
  {
    name: "ifa_save",
    description: "触发 iFA 工具栏“保存项目”按钮（纯 UIA，不抢鼠标）。",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "ifa_dialogs",
    description: "列出当前 iFA 模态弹窗；可选 dismiss=true 自动关闭普通提示/完成弹窗。",
    inputSchema: {
      type: "object",
      properties: {
        dismiss: { type: "boolean", description: "是否自动关闭普通提示弹窗，默认 false" },
      },
    },
  },
  {
    name: "ifa_add_device",
    description: "向当前打开的工程（含空白工程）添加一个新设备（PLC 控制器、HMI 触摸屏或 PC 系统）。支持自动展开型号树匹配型号。",
    inputSchema: {
      type: "object",
      required: ["model"],
      properties: {
        category: { type: "string", enum: ["PLC", "HMI", "PC系统"], description: "设备大类，默认 PLC" },
        model: { type: "string", description: "目标设备型号关键字，如 EVO523-0808TN(TP)、AC802、IT9070E 等" },
        deviceName: { type: "string", description: "自定义设备名称（可选，默认使用 iFA 自动命名如 Device / HMI_1）" },
      },
    },
  },

  // --- Group B: Project Inspection & Code Reading (11) ---
  {
    name: "ifa_project_tree",
    description: "零界面毫秒级直读磁盘 ProjectSummaryInfo.json，获取 PLC 完整工程树（所有 PRG/FB/FUN/Method/Action/Property/GVL/DUT/Task/Axis/Hardware 及其路径、GUID）。",
    inputSchema: {
      type: "object",
      properties: {
        projectPath: { type: "string", description: ".fasln 文件路径或工程根目录（若省略则自动读取当前运行 iFA 打开的工程）" },
        typeFilter: { type: "string", description: "按对象类型过滤，如 POU / FunctionBlock / Program / Method / Action / Property / GVL / DUT / Task / Axis / DeviceObject" },
        nameContains: { type: "string", description: "按名称或路径关键字过滤" },
        maxNodes: { type: "number", description: "最多返回节点数，默认 300" },
      },
    },
  },
  {
    name: "ifa_export_xml",
    description: "无鼠标触发 Device -> PLCopenXML -> 从设备导出，导出标准 PLCopenXML v2.01 文件并刷新内存源码缓存。支持 scope='programming'（仅编程，更快）或 scope='full'（全设备，含任务配置/运动轴/硬件配置）。",
    inputSchema: {
      type: "object",
      properties: {
        deviceName: { type: "string", description: "PLC 设备名称关键字（可选，默认首个 PLC 设备）" },
        scope: { type: "string", enum: ["programming", "full"], description: "导出范围：programming（仅编程，默认）或 full（整机含任务/轴/硬件）" },
        exportPath: { type: "string", description: "自定义导出 .xml 保存路径（可选）" },
      },
    },
  },
  {
    name: "ifa_list_objects",
    description: "列出当前 PLC 工程所有已解析的 POU、Action、Method、Property、GVL、DUT、Task 及其所属关系与文件夹路径。",
    inputSchema: {
      type: "object",
      properties: {
        kind: {
          type: "string",
          enum: ["all", "pou", "action", "method", "property", "gvl", "dut", "task"],
          description: "筛选对象类别，默认 all",
        },
        nameContains: { type: "string", description: "按名称、所属 POU 或路径关键字筛选" },
        deviceName: { type: "string", description: "PLC 设备名（可选）" },
        refresh: { type: "boolean", description: "是否强制重新导出 XML 刷新缓存，默认 false" },
      },
    },
  },
  {
    name: "ifa_list_hardware",
    description: "查看 PLC 的任务配置（Tasks：周期/优先级/看门狗/绑定的 PRG 列表）、运动控制轴（Axes：轴类型/单位/软限位等参数）及硬件配置（Hardware：主控/总线/IO 模块树）。首次调用将自动导出 full 范围 XML。",
    inputSchema: {
      type: "object",
      properties: {
        deviceName: { type: "string", description: "PLC 设备名（可选）" },
        refresh: { type: "boolean", description: "是否强制重新导出全设备 XML，默认 false" },
      },
    },
  },
  {
    name: "ifa_read_pou",
    description: "读取指定 POU（PRG/FB/FUN）的完整 IEC 61131-3 ST 源码（含变量声明、注释、实现体以及关联的 Action/Method/Property 清单）。",
    inputSchema: {
      type: "object",
      required: ["name"],
      properties: {
        name: { type: "string", description: "POU 名称" },
        deviceName: { type: "string", description: "PLC 设备名（可选）" },
        refresh: { type: "boolean", description: "是否重新导出最新代码，默认 false" },
      },
    },
  },
  {
    name: "ifa_read_action",
    description: "读取指定 POU 下某个 Action（动作）的完整 ST/LD 源码。",
    inputSchema: {
      type: "object",
      required: ["name"],
      properties: {
        parentPou: { type: "string", description: "所属父 POU 名称（如 FB_Station；若全工程唯一可省略）" },
        name: { type: "string", description: "Action 名称（如 act_AutoRun）" },
        deviceName: { type: "string", description: "PLC 设备名（可选）" },
        refresh: { type: "boolean", description: "是否重新导出最新代码，默认 false" },
      },
    },
  },
  {
    name: "ifa_read_method",
    description: "读取指定 FB 下某个 Method（方法）的完整访问修饰符、返回值、局部变量声明与 ST 实现源码。",
    inputSchema: {
      type: "object",
      required: ["name"],
      properties: {
        parentPou: { type: "string", description: "所属父 FB 名称（如 FB_MotorCtrl；若全工程唯一可省略）" },
        name: { type: "string", description: "Method 名称" },
        deviceName: { type: "string", description: "PLC 设备名（可选）" },
        refresh: { type: "boolean", description: "是否重新导出最新代码，默认 false" },
      },
    },
  },
  {
    name: "ifa_read_property",
    description: "读取指定 FB 下某个 Property（属性）的返回类型与 Get/Set 访问器 ST 源码。",
    inputSchema: {
      type: "object",
      required: ["name"],
      properties: {
        parentPou: { type: "string", description: "所属父 FB 名称（若全工程唯一可省略）" },
        name: { type: "string", description: "Property 名称" },
        deviceName: { type: "string", description: "PLC 设备名（可选）" },
        refresh: { type: "boolean", description: "是否重新导出最新代码，默认 false" },
      },
    },
  },
  {
    name: "ifa_read_gvl",
    description: "读取指定全局变量表（GVL）的完整 VAR_GLOBAL ... END_VAR 声明与注释。",
    inputSchema: {
      type: "object",
      required: ["name"],
      properties: {
        name: { type: "string", description: "GVL 名称" },
        deviceName: { type: "string", description: "PLC 设备名（可选）" },
        refresh: { type: "boolean", description: "是否重新导出最新代码，默认 false" },
      },
    },
  },
  {
    name: "ifa_read_dut",
    description: "读取指定自定义数据类型（STRUCT / ENUM）的完整 TYPE ... END_TYPE 定义与注释。",
    inputSchema: {
      type: "object",
      required: ["name"],
      properties: {
        name: { type: "string", description: "DUT 名称" },
        deviceName: { type: "string", description: "PLC 设备名（可选）" },
        refresh: { type: "boolean", description: "是否重新导出最新代码，默认 false" },
      },
    },
  },
  {
    name: "ifa_search_code",
    description: "在 PLC 工程所有 POU、Action、Method、Property、GVL、DUT 的源码中按关键字或正则表达式全文搜索。",
    inputSchema: {
      type: "object",
      required: ["query"],
      properties: {
        query: { type: "string", description: "搜索关键字或正则表达式" },
        regex: { type: "boolean", description: "是否按正则匹配，默认 false" },
        maxMatches: { type: "number", description: "最多返回匹配条数，默认 60" },
        refresh: { type: "boolean", description: "是否先重新导出最新源码，默认 false" },
      },
    },
  },

  // --- Group C: PLC Code, OO Members, Tasks & Atomic Bundle Write (9) ---
  {
    name: "ifa_write_pou",
    description: "新建或覆盖写入一个 ST 程序块（PRG / FB / FUN）。自动生成 PLCopenXML v2.01 并无鼠标导入 iFA（仅勾“编程”）。写入后请调用 ifa_compile 验证。",
    inputSchema: {
      type: "object",
      required: ["name", "implementation"],
      properties: {
        name: { type: "string", description: "POU 名称，如 PRG_Main 或 FB_Cylinder" },
        pouType: { type: "string", enum: ["program", "functionBlock", "function"], description: "块类型，默认 program" },
        returnType: { type: "string", description: "当 pouType=function 时的返回值类型" },
        declaration: { type: "string", description: "标准 IEC 61131-3 变量声明块（VAR_INPUT/VAR_OUTPUT/VAR_IN_OUT/VAR ... END_VAR）" },
        implementation: { type: "string", description: "ST 语言实现代码体" },
        folderPath: { type: "string", description: "可选目标文件夹路径（相对于“编程”节点）" },
        documentation: { type: "string", description: "可选块级注释" },
        conflictMode: { type: "string", enum: ["overwrite", "rename", "skip"], description: "重名冲突策略，默认 overwrite" },
        deviceName: { type: "string", description: "PLC 设备名（可选）" },
      },
    },
  },
  {
    name: "ifa_write_gvl",
    description: "新建或覆盖写入一个全局变量表（GVL）。",
    inputSchema: {
      type: "object",
      required: ["name", "declaration"],
      properties: {
        name: { type: "string", description: "全局变量表名称，如 GVL_App" },
        declaration: { type: "string", description: "VAR_GLOBAL ... END_VAR 文本（也可省略头尾直接写变量行）" },
        folderPath: { type: "string", description: "可选目标文件夹路径" },
        documentation: { type: "string", description: "可选注释" },
        conflictMode: { type: "string", enum: ["overwrite", "rename", "skip"], description: "重名冲突策略，默认 overwrite" },
        deviceName: { type: "string", description: "PLC 设备名（可选）" },
      },
    },
  },
  {
    name: "ifa_write_dut",
    description: "新建或覆盖写入一个自定义数据类型（STRUCT 或 ENUM）。",
    inputSchema: {
      type: "object",
      required: ["name", "code"],
      properties: {
        name: { type: "string", description: "数据类型名称，如 ST_Cylinder 或 E_MachineState" },
        code: { type: "string", description: "标准 ST TYPE 定义（STRUCT ... END_STRUCT 或枚举 (...)）" },
        folderPath: { type: "string", description: "可选目标文件夹路径" },
        documentation: { type: "string", description: "可选注释" },
        conflictMode: { type: "string", enum: ["overwrite", "rename", "skip"], description: "重名冲突策略，默认 overwrite" },
        deviceName: { type: "string", description: "PLC 设备名（可选）" },
      },
    },
  },
  {
    name: "ifa_write_action",
    description: "为指定 FB 或 PRG 新建或覆盖一个 Action（动作），自动解析父 POU 的真实文件夹路径与 GUID。",
    inputSchema: {
      type: "object",
      required: ["parentPou", "name", "implementation"],
      properties: {
        parentPou: { type: "string", description: "父 POU 名称（如 FB_Station 或 PRG_Main）" },
        name: { type: "string", description: "Action 名称（如 act_AutoRun）" },
        implementation: { type: "string", description: "Action 的 ST 实现代码" },
        parentType: { type: "string", enum: ["Logic_FB", "Logic_PRG"], description: "可选，父 POU 类型（自动从工程推断）" },
        folderPath: { type: "string", description: "可选，父 POU 所在文件夹路径（自动从工程推断）" },
        conflictMode: { type: "string", enum: ["overwrite", "rename", "skip"], description: "重名策略，默认 overwrite" },
        deviceName: { type: "string", description: "PLC 设备名（可选）" },
      },
    },
  },
  {
    name: "ifa_write_method",
    description: "为指定 FB 新建或覆盖一个 Method（面向对象方法），支持访问修饰符、返回值与局部变量声明。",
    inputSchema: {
      type: "object",
      required: ["parentPou", "name", "implementation"],
      properties: {
        parentPou: { type: "string", description: "父 FB 名称" },
        name: { type: "string", description: "Method 名称（如 m_Reset）" },
        accessModifier: { type: "string", enum: ["Public", "Private", "Protected", "Internal"], description: "访问修饰符，默认 Public" },
        returnType: { type: "string", description: "返回值类型（可选，如 BOOL / INT / REAL）" },
        declaration: { type: "string", description: "方法局部变量声明块（VAR_INPUT/VAR_OUTPUT/VAR ... END_VAR）" },
        implementation: { type: "string", description: "ST 实现代码" },
        folderPath: { type: "string", description: "可选，父 FB 所在文件夹路径（自动推断）" },
        conflictMode: { type: "string", enum: ["overwrite", "rename", "skip"], description: "重名策略，默认 overwrite" },
        deviceName: { type: "string", description: "PLC 设备名（可选）" },
      },
    },
  },
  {
    name: "ifa_write_property",
    description: "为指定 FB 新建或覆盖一个 Property（属性）及其 Get/Set 访问器。",
    inputSchema: {
      type: "object",
      required: ["parentPou", "name", "returnType"],
      properties: {
        parentPou: { type: "string", description: "父 FB 名称" },
        name: { type: "string", description: "Property 名称（如 p_CurrentStep）" },
        returnType: { type: "string", description: "属性数据类型，如 INT / BOOL / REAL" },
        accessModifier: { type: "string", enum: ["Public", "Private", "Protected", "Internal"], description: "访问修饰符，默认 Public" },
        hasGet: { type: "boolean", description: "是否包含 Get 访问器，默认 true" },
        getCode: { type: "string", description: "Get 访问器 ST 代码（如 p_CurrentStep := iStep;）" },
        hasSet: { type: "boolean", description: "是否包含 Set 访问器，默认 true" },
        setCode: { type: "string", description: "Set 访问器 ST 代码（如 iStep := p_CurrentStep;）" },
        folderPath: { type: "string", description: "可选，父 FB 所在文件夹路径（自动推断）" },
        conflictMode: { type: "string", enum: ["overwrite", "rename", "skip"], description: "重名策略，默认 overwrite" },
        deviceName: { type: "string", description: "PLC 设备名（可选）" },
      },
    },
  },
  {
    name: "ifa_write_task",
    description: "新建或修改 PLC 任务配置（如 MainTask），设置扫描周期、优先级、看门狗以及挂载要循环执行的 PRG 列表。",
    inputSchema: {
      type: "object",
      required: ["name", "pouInstances"],
      properties: {
        name: { type: "string", description: "任务名称，如 MainTask 或 FastTask" },
        pouInstances: {
          type: "array",
          items: { type: "string" },
          description: "该任务按顺序调用的 PRG 名称数组，如 [\"PRG_Main\", \"PRG_IO\"]",
        },
        priority: { type: "number", description: "任务优先级（0~31，越小越高），默认 2" },
        kindOfTask: { type: "string", enum: ["Cyclic", "Freewheeling", "Event"], description: "任务类型，默认 Cyclic" },
        interval: { type: "number", description: "循环周期数值，默认 4" },
        intervalUnit: { type: "string", enum: ["ms", "us"], description: "周期单位，默认 ms" },
        watchdogEnabled: { type: "boolean", description: "是否启用看门狗，默认 false" },
        watchdogTime: { type: "number", description: "看门狗时间（ms），默认 0" },
        conflictMode: { type: "string", enum: ["overwrite", "rename", "skip"], description: "重名策略，默认 overwrite" },
        deviceName: { type: "string", description: "PLC 设备名（可选）" },
      },
    },
  },
  {
    name: "ifa_write_bundle",
    description: "【推荐高效工具】原子级一次批量写入完整 PLC 功能模块！单次导入可同时包含多个 DUT、GVL、POU（PRG/FB/FUN）、Action、Method、Property 和 Task 调度配置，自动关联内部 GUID 与父子路径。",
    inputSchema: {
      type: "object",
      properties: {
        duts: { type: "array", items: { type: "object" }, description: "DUT 定义数组 [{name, code, folderPath?, documentation?}]" },
        gvls: { type: "array", items: { type: "object" }, description: "GVL 定义数组 [{name, declaration, folderPath?, documentation?}]" },
        pous: { type: "array", items: { type: "object" }, description: "POU 定义数组 [{name, pouType, returnType?, declaration?, implementation, folderPath?, documentation?}]" },
        actions: { type: "array", items: { type: "object" }, description: "Action 数组 [{parentPou, name, implementation, parentType?, folderPath?}]" },
        methods: { type: "array", items: { type: "object" }, description: "Method 数组 [{parentPou, name, accessModifier?, returnType?, declaration?, implementation, folderPath?}]" },
        properties: { type: "array", items: { type: "object" }, description: "Property 数组 [{parentPou, name, returnType, accessModifier?, hasGet?, getCode?, hasSet?, setCode?, folderPath?}]" },
        tasks: { type: "array", items: { type: "object" }, description: "Task 数组 [{name, pouInstances, priority?, kindOfTask?, interval?, intervalUnit?, watchdogEnabled?, watchdogTime?}]" },
        conflictMode: { type: "string", enum: ["overwrite", "rename", "skip"], description: "重名冲突策略，默认 overwrite" },
        deviceName: { type: "string", description: "PLC 设备名（可选）" },
      },
    },
  },
  {
    name: "ifa_import_xml",
    description: "进阶工具：将任意标准 PLCopenXML v2.01 文件导入当前 PLC 设备。默认仅勾选 [\"编程\"]，也可传入 scopeNodes 如 [\"编程\", \"任务配置\"]。",
    inputSchema: {
      type: "object",
      required: ["importPath"],
      properties: {
        importPath: { type: "string", description: "本地 .xml 文件绝对路径" },
        scopeNodes: { type: "array", items: { type: "string" }, description: "导入窗口勾选的节点列表，默认 [\"编程\"]" },
        conflictMode: { type: "string", enum: ["overwrite", "rename", "skip"], description: "重名冲突策略，默认 overwrite" },
        deviceName: { type: "string", description: "PLC 设备名（可选）" },
      },
    },
  },

  // --- Group D: Compile, Diagnostics, IO & Simulation (4) ---
  {
    name: "ifa_compile",
    description: "选中指定 PLC（或 isHmi=true 选中 HMI）并触发原生“编译”或“重新编译”，抓取底部“编译”、“预检查”和“输出”面板全部错误、警告与统计。",
    inputSchema: {
      type: "object",
      properties: {
        deviceName: { type: "string", description: "设备名（可选，默认首个 PLC；当 isHmi=true 时默认首个 HMI）" },
        isHmi: { type: "boolean", description: "是否编译 HMI 设备，默认 false（编译 PLC）" },
        rebuild: { type: "boolean", description: "是否执行“重新编译”（全量重新构建），默认 false" },
        timeoutSec: { type: "number", description: "编译等待超时秒数，默认 60" },
      },
    },
  },
  {
    name: "ifa_get_diagnostics",
    description: "直接读取 iFA 底部巡视区“编译”、“预检查”和“输出”三个标签页的当前诊断信息（不重新触发编译）。",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "ifa_export_io_mapping",
    description: "触发 PLC 设备右键“导出IO映射”，将硬件 IO 地址与变量映射表导出到指定文件。",
    inputSchema: {
      type: "object",
      required: ["exportPath"],
      properties: {
        exportPath: { type: "string", description: "导出目标文件路径（如 C:\\path\\to\\io_mapping.xlsx）" },
        deviceName: { type: "string", description: "PLC 设备名（可选）" },
      },
    },
  },
  {
    name: "ifa_sim_control",
    description: "安全控制 iFA 本地虚拟仿真与 PC 运行系统（仅限本地仿真：start_sim / start_pc_runtime / run / stop / go_offline；物理真机 PLC 下载永久禁止）。",
    inputSchema: {
      type: "object",
      required: ["command"],
      properties: {
        command: {
          type: "string",
          enum: ["start_sim", "start_pc_runtime", "run", "stop", "go_offline"],
          description: "仿真控制指令",
        },
        deviceName: { type: "string", description: "PLC 设备名（可选）" },
      },
    },
  },

  // --- Group E: HMI (View) Automation (6) ---
  {
    name: "ifa_hmi_tree",
    description: "展开并读取 HMI 设备树节点（设备组态、运行配置、画面、变量、连接、报警、记录、报表、脚本、配方等），可选继续展开 画面/变量/脚本 子项。",
    inputSchema: {
      type: "object",
      properties: {
        hmiName: { type: "string", description: "HMI 设备名关键字（可选，默认首个 HMI 如 HMI_1[IT9070E]）" },
        expandSubnodes: { type: "boolean", description: "是否同时展开 画面/变量/脚本 节点，默认 true" },
      },
    },
  },
  {
    name: "ifa_hmi_add_screen",
    description: "在 HMI“画面”节点下右键新建一个画面（添加画面）或画面分组（isGroup=true -> 添加组）。",
    inputSchema: {
      type: "object",
      properties: {
        hmiName: { type: "string", description: "HMI 设备名（可选）" },
        isGroup: { type: "boolean", description: "true=添加画面组，false=添加画面（默认）" },
      },
    },
  },
  {
    name: "ifa_hmi_add_script",
    description: "在 HMI“脚本”节点下右键新建一个脚本（添加脚本）或脚本分组（isGroup=true -> 添加组）。",
    inputSchema: {
      type: "object",
      properties: {
        hmiName: { type: "string", description: "HMI 设备名（可选）" },
        isGroup: { type: "boolean", description: "true=添加脚本组，false=添加脚本（默认）" },
      },
    },
  },
  {
    name: "ifa_hmi_sync_plc_vars",
    description: "触发 HMI“变量 -> 同步PLC变量”，将 PLC 全局变量/符号自动同步至 HMI 变量系统。",
    inputSchema: {
      type: "object",
      properties: {
        hmiName: { type: "string", description: "HMI 设备名（可选）" },
      },
    },
  },
  {
    name: "ifa_hmi_variables",
    description: "读写 HMI 变量表（官方 24 列 .xlsx 规范）：mode='export' 导出并解析为 JSON 变量数组；mode='import' 将传入的 variables 对象数组（或指定 xlsxPath）自动封装为官方格式 .xlsx 并导入 HMI！",
    inputSchema: {
      type: "object",
      required: ["mode"],
      properties: {
        mode: { type: "string", enum: ["export", "import"], description: "操作模式：export（导出并解析全部变量表）或 import（批量导入）" },
        hmiName: { type: "string", description: "HMI 设备名（可选）" },
        tableName: { type: "string", description: "仅 mode='import' 时使用：目标 HMI 变量表名（默认 '默认变量表'；iFA 按文件名匹配或新建变量表）" },
        xlsxPath: { type: "string", description: "自定义 .xlsx 文件路径（可选；export 时保存位置，import 时若不传 variables 则直接导入此文件）" },
        variables: {
          type: "array",
          items: { type: "object" },
          description: "仅 mode='import' 时使用：变量对象数组，字段支持 name(名称), dataType(数据类型如BOOL/INT/DINT/REAL/STRING), linkerName(连接), deviceName(设备名称), referVariableName(引用变量), address(地址), sampleCycle(采集周期如1s), description(描述), initialValue(初始值) 等官方 24 列",
        },
      },
    },
  },
  {
    name: "ifa_hmi_compile",
    description: "选中 HMI 设备并触发原生“编译”或“重新编译”，抓取底部编译面板的全部 HMI 错误与警告。",
    inputSchema: {
      type: "object",
      properties: {
        hmiName: { type: "string", description: "HMI 设备名（可选，默认首个 HMI）" },
        rebuild: { type: "boolean", description: "是否执行“重新编译”，默认 false" },
        timeoutSec: { type: "number", description: "等待编译超时秒数，默认 60" },
      },
    },
  },
];

// =============================================================================
// Tool Execution Router
// =============================================================================

async function handleToolCall(name, args = {}) {
  switch (name) {
    // --- Group A ---
    case "ifa_rules":
      return { ok: true, rules: loadRulesText() };

    case "ifa_status": {
      const st = await runBridge({ action: "status" });
      if (st.projectPath) lastKnownProjectPath = st.projectPath;
      return st;
    }

    case "ifa_launch": {
      invalidateXmlCache();
      recentPouMeta.clear();
      const res = await runBridge(
        {
          action: "launch",
          ifaExe: args.ifaExe || DEFAULT_IFA_EXE,
          projectPath: args.projectPath || process.env.IFA_PROJECT_PATH || "",
          timeoutSec: args.timeoutSec || 50,
        },
        ((args.timeoutSec || 50) + 20) * 1000
      );
      if (res.projectPath) lastKnownProjectPath = res.projectPath;
      return res;
    }

    case "ifa_save":
      return await runBridge({ action: "save" });

    case "ifa_dialogs":
      return await runBridge({ action: "dialogs", dismiss: Boolean(args.dismiss) });

    case "ifa_add_device": {
      invalidateXmlCache();
      return await runBridge(
        {
          action: "add_device",
          category: args.category || "PLC",
          model: args.model,
          deviceName: args.deviceName || "",
        },
        90000
      );
    }

    // --- Group B ---
    case "ifa_project_tree": {
      let projPath = args.projectPath || (await getCurrentProjectPath());
      if (!projPath) {
        throw new Error("未传入 projectPath，且当前未检测到已打开工程的 iFA.exe。");
      }
      return readProjectTreeFromDisk(projPath, {
        typeFilter: args.typeFilter,
        nameContains: args.nameContains,
        maxNodes: args.maxNodes || 300,
      });
    }

    case "ifa_export_xml": {
      const scope = args.scope === "full" ? "full" : "programming";
      const c = await ensureXmlCache({
        deviceName: args.deviceName,
        forceExport: true,
        exportPath: args.exportPath || "",
        scope,
      });
      return {
        ok: true,
        device: c.device,
        projectPath: c.projectPath,
        scope,
        exportPath: c.xmlPath,
        counts: {
          pous: c.parsed.pous.length,
          actions: c.parsed.actions.length,
          methods: c.parsed.methods.length,
          properties: c.parsed.properties.length,
          gvls: c.parsed.gvls.length,
          duts: c.parsed.duts.length,
          tasks: c.parsed.tasks.length,
          axes: c.parsed.axes.length,
          hardware: c.parsed.hardware.length,
        },
      };
    }

    case "ifa_list_objects": {
      const kind = args.kind || "all";
      const needFull = kind === "task";
      const c = await ensureXmlCache({
        deviceName: args.deviceName,
        forceExport: Boolean(args.refresh),
        scope: needFull ? "full" : "programming",
      });
      const kw = (args.nameContains || "").toLowerCase();
      const match = (s) => !kw || String(s || "").toLowerCase().includes(kw);

      const out = { ok: true, device: c.device, scope: c.scope, cachedXml: c.xmlPath };
      if (kind === "all" || kind === "pou") {
        out.pous = c.parsed.pous
          .filter((p) => match(p.name) || match(p.folderPath))
          .map((p) => ({
            name: p.name,
            pouType: p.pouType,
            bodyLang: p.bodyLang,
            folderPath: p.folderPath,
            lines: (p.bodyCode || "").split(/\r?\n/).length,
            actions: (p.actions || []).map((a) => a.name),
            methods: (p.methods || []).map((m) => m.name),
            properties: (p.properties || []).map((pr) => pr.name),
          }));
      }
      if (kind === "all" || kind === "action") {
        out.actions = c.parsed.actions
          .filter((a) => match(a.name) || match(a.parentPou) || match(a.folderPath))
          .map((a) => ({
            parentPou: a.parentPou,
            name: a.name,
            lang: a.lang,
            folderPath: a.folderPath,
            lines: (a.code || "").split(/\r?\n/).length,
          }));
      }
      if (kind === "all" || kind === "method") {
        out.methods = c.parsed.methods
          .filter((m) => match(m.name) || match(m.parentPou) || match(m.folderPath))
          .map((m) => ({
            parentPou: m.parentPou,
            name: m.name,
            accessModifier: m.accessModifier,
            returnType: m.returnType,
            folderPath: m.folderPath,
            lines: (m.code || "").split(/\r?\n/).length,
          }));
      }
      if (kind === "all" || kind === "property") {
        out.properties = c.parsed.properties
          .filter((p) => match(p.name) || match(p.parentPou) || match(p.folderPath))
          .map((p) => ({
            parentPou: p.parentPou,
            name: p.name,
            returnType: p.returnType,
            accessModifier: p.accessModifier,
            hasGet: p.hasGet,
            hasSet: p.hasSet,
            folderPath: p.folderPath,
          }));
      }
      if (kind === "all" || kind === "gvl") {
        out.gvls = c.parsed.gvls
          .filter((g) => match(g.name) || match(g.folderPath))
          .map((g) => ({
            name: g.name,
            folderPath: g.folderPath,
            varCount: g.variables.length,
          }));
      }
      if (kind === "all" || kind === "dut") {
        out.duts = c.parsed.duts
          .filter((d) => match(d.name) || match(d.folderPath))
          .map((d) => ({
            name: d.name,
            kind: d.kind,
            folderPath: d.folderPath,
            memberCount: d.kind === "struct" ? d.fields.length : d.enumValues.length,
          }));
      }
      if (kind === "task" || (kind === "all" && c.parsed.tasks.length > 0)) {
        out.tasks = c.parsed.tasks.filter((t) => match(t.name));
      }
      return out;
    }

    case "ifa_list_hardware": {
      const c = await ensureXmlCache({
        deviceName: args.deviceName,
        forceExport: Boolean(args.refresh),
        scope: "full",
      });
      return {
        ok: true,
        device: c.device,
        cachedXml: c.xmlPath,
        taskCount: c.parsed.tasks.length,
        axisCount: c.parsed.axes.length,
        hardwareCount: c.parsed.hardware.length,
        tasks: c.parsed.tasks,
        axes: c.parsed.axes,
        hardware: c.parsed.hardware,
      };
    }

    case "ifa_read_pou": {
      const c = await ensureXmlCache({
        deviceName: args.deviceName,
        forceExport: Boolean(args.refresh),
      });
      const target = String(args.name || "").toLowerCase();
      const pou = c.parsed.pous.find((p) => p.name.toLowerCase() === target);
      if (!pou) {
        const similar = c.parsed.pous
          .filter((p) => p.name.toLowerCase().includes(target))
          .slice(0, 10)
          .map((p) => p.name);
        throw new Error(`未找到 POU '${args.name}'。相近名称：${similar.join(", ") || "无"}`);
      }
      return {
        ok: true,
        name: pou.name,
        pouType: pou.pouType,
        bodyLang: pou.bodyLang,
        folderPath: pou.folderPath,
        actions: (pou.actions || []).map((a) => a.name),
        methods: (pou.methods || []).map((m) => m.name),
        properties: (pou.properties || []).map((p) => p.name),
        stCode: renderPouAsSt(pou),
      };
    }

    case "ifa_read_action": {
      const c = await ensureXmlCache({
        deviceName: args.deviceName,
        forceExport: Boolean(args.refresh),
      });
      const tName = String(args.name || "").toLowerCase();
      const tParent = String(args.parentPou || "").toLowerCase();
      const act = c.parsed.actions.find(
        (a) => a.name.toLowerCase() === tName && (!tParent || a.parentPou.toLowerCase() === tParent)
      );
      if (!act) {
        const similar = c.parsed.actions
          .filter((a) => a.name.toLowerCase().includes(tName) || (tParent && a.parentPou.toLowerCase().includes(tParent)))
          .slice(0, 12)
          .map((a) => `${a.parentPou}.${a.name}`);
        throw new Error(`未找到 Action '${args.parentPou ? args.parentPou + "." : ""}${args.name}'。相近：${similar.join(", ") || "无"}`);
      }
      return {
        ok: true,
        parentPou: act.parentPou,
        name: act.name,
        lang: act.lang,
        folderPath: act.folderPath,
        stCode: renderActionAsSt(act),
      };
    }

    case "ifa_read_method": {
      const c = await ensureXmlCache({
        deviceName: args.deviceName,
        forceExport: Boolean(args.refresh),
      });
      const tName = String(args.name || "").toLowerCase();
      const tParent = String(args.parentPou || "").toLowerCase();
      const meth = c.parsed.methods.find(
        (m) => m.name.toLowerCase() === tName && (!tParent || m.parentPou.toLowerCase() === tParent)
      );
      if (!meth) {
        const similar = c.parsed.methods
          .filter((m) => m.name.toLowerCase().includes(tName) || (tParent && m.parentPou.toLowerCase().includes(tParent)))
          .slice(0, 12)
          .map((m) => `${m.parentPou}.${m.name}`);
        throw new Error(`未找到 Method '${args.parentPou ? args.parentPou + "." : ""}${args.name}'。相近：${similar.join(", ") || "无"}`);
      }
      return {
        ok: true,
        parentPou: meth.parentPou,
        name: meth.name,
        accessModifier: meth.accessModifier,
        returnType: meth.returnType,
        folderPath: meth.folderPath,
        stCode: renderMethodAsSt(meth),
      };
    }

    case "ifa_read_property": {
      const c = await ensureXmlCache({
        deviceName: args.deviceName,
        forceExport: Boolean(args.refresh),
      });
      const tName = String(args.name || "").toLowerCase();
      const tParent = String(args.parentPou || "").toLowerCase();
      const prop = c.parsed.properties.find(
        (p) => p.name.toLowerCase() === tName && (!tParent || p.parentPou.toLowerCase() === tParent)
      );
      if (!prop) {
        const similar = c.parsed.properties
          .filter((p) => p.name.toLowerCase().includes(tName) || (tParent && p.parentPou.toLowerCase().includes(tParent)))
          .slice(0, 12)
          .map((p) => `${p.parentPou}.${p.name}`);
        throw new Error(`未找到 Property '${args.parentPou ? args.parentPou + "." : ""}${args.name}'。相近：${similar.join(", ") || "无"}`);
      }
      return {
        ok: true,
        parentPou: prop.parentPou,
        name: prop.name,
        returnType: prop.returnType,
        accessModifier: prop.accessModifier,
        hasGet: prop.hasGet,
        hasSet: prop.hasSet,
        folderPath: prop.folderPath,
        stCode: renderPropertyAsSt(prop),
      };
    }

    case "ifa_read_gvl": {
      const c = await ensureXmlCache({
        deviceName: args.deviceName,
        forceExport: Boolean(args.refresh),
      });
      const target = String(args.name || "").toLowerCase();
      const gvl = c.parsed.gvls.find((g) => g.name.toLowerCase() === target);
      if (!gvl) {
        const all = c.parsed.gvls.map((g) => g.name);
        throw new Error(`未找到 GVL '${args.name}'。可用 GVL：${all.join(", ")}`);
      }
      return {
        ok: true,
        name: gvl.name,
        folderPath: gvl.folderPath,
        varCount: gvl.variables.length,
        stCode: renderGvlAsSt(gvl),
      };
    }

    case "ifa_read_dut": {
      const c = await ensureXmlCache({
        deviceName: args.deviceName,
        forceExport: Boolean(args.refresh),
      });
      const target = String(args.name || "").toLowerCase();
      const dut = c.parsed.duts.find((d) => d.name.toLowerCase() === target);
      if (!dut) {
        const similar = c.parsed.duts
          .filter((d) => d.name.toLowerCase().includes(target))
          .slice(0, 10)
          .map((d) => d.name);
        throw new Error(`未找到 DUT '${args.name}'。相近名称：${similar.join(", ") || "无"}`);
      }
      return {
        ok: true,
        name: dut.name,
        kind: dut.kind,
        folderPath: dut.folderPath,
        stCode: renderDutAsSt(dut),
      };
    }

    case "ifa_search_code": {
      const c = await ensureXmlCache({ forceExport: Boolean(args.refresh) });
      const maxMatches = args.maxMatches || 60;
      const re = args.regex ? new RegExp(args.query, "i") : null;
      const needle = String(args.query || "").toLowerCase();
      const matches = [];

      const scanText = (kind, objName, folderPath, text) => {
        const lines = String(text || "").split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          if (matches.length >= maxMatches) return;
          const hit = re ? re.test(lines[i]) : lines[i].toLowerCase().includes(needle);
          if (hit) {
            matches.push({ kind, name: objName, folderPath, line: i + 1, text: lines[i].trim() });
          }
        }
      };

      for (const p of c.parsed.pous) scanText(`POU(${p.pouType})`, p.name, p.folderPath, renderPouAsSt(p));
      for (const a of c.parsed.actions) scanText("Action", `${a.parentPou}.${a.name}`, a.folderPath, renderActionAsSt(a));
      for (const m of c.parsed.methods) scanText("Method", `${m.parentPou}.${m.name}`, m.folderPath, renderMethodAsSt(m));
      for (const pr of c.parsed.properties) scanText("Property", `${pr.parentPou}.${pr.name}`, pr.folderPath, renderPropertyAsSt(pr));
      for (const g of c.parsed.gvls) scanText("GVL", g.name, g.folderPath, renderGvlAsSt(g));
      for (const d of c.parsed.duts) scanText(`DUT(${d.kind})`, d.name, d.folderPath, renderDutAsSt(d));

      return { ok: true, query: args.query, matchCount: matches.length, matches };
    }

    // --- Group C ---
    case "ifa_write_pou": {
      const ctx = await resolveProjectContext({ deviceName: args.deviceName });
      const xml = buildPouXml({
        name: args.name,
        pouType: args.pouType || "program",
        returnType: args.returnType || "",
        declaration: args.declaration || "",
        implementation: args.implementation || "",
        folderPath: args.folderPath || "",
        documentation: args.documentation || "",
        deviceName: ctx.deviceName,
        deviceGuid: ctx.deviceGuid,
        progGuid: ctx.progGuid,
      });
      const tmpXml = path.join(CACHE_DIR, `import_pou_${args.name}_${Date.now()}.xml`);
      fs.writeFileSync(tmpXml, xml, "utf8");
      const res = await runBridge({
        action: "import_xml",
        deviceName: args.deviceName || "",
        importPath: tmpXml,
        conflictMode: args.conflictMode || "overwrite",
        scopeNodes: ["编程"],
      });
      rememberPouMeta({
        name: args.name,
        pouType: args.pouType || "program",
        folderPath: args.folderPath || "",
        deviceName: ctx.deviceName,
      });
      invalidateXmlCache();
      return { ...res, generatedXml: tmpXml, reminder: "请继续调用 ifa_compile 验证编译结果。" };
    }

    case "ifa_write_gvl": {
      const ctx = await resolveProjectContext({ deviceName: args.deviceName });
      const xml = buildGvlXml({
        name: args.name,
        declaration: args.declaration || "",
        folderPath: args.folderPath || "",
        documentation: args.documentation || "",
        deviceName: ctx.deviceName,
        deviceGuid: ctx.deviceGuid,
        progGuid: ctx.progGuid,
      });
      const tmpXml = path.join(CACHE_DIR, `import_gvl_${args.name}_${Date.now()}.xml`);
      fs.writeFileSync(tmpXml, xml, "utf8");
      const res = await runBridge({
        action: "import_xml",
        deviceName: args.deviceName || "",
        importPath: tmpXml,
        conflictMode: args.conflictMode || "overwrite",
        scopeNodes: ["编程"],
      });
      invalidateXmlCache();
      return { ...res, generatedXml: tmpXml, reminder: "请继续调用 ifa_compile 验证编译结果。" };
    }

    case "ifa_write_dut": {
      const ctx = await resolveProjectContext({ deviceName: args.deviceName });
      const xml = buildDutXml({
        name: args.name,
        code: args.code || "",
        folderPath: args.folderPath || "",
        documentation: args.documentation || "",
        deviceName: ctx.deviceName,
        deviceGuid: ctx.deviceGuid,
        progGuid: ctx.progGuid,
      });
      const tmpXml = path.join(CACHE_DIR, `import_dut_${args.name}_${Date.now()}.xml`);
      fs.writeFileSync(tmpXml, xml, "utf8");
      const res = await runBridge({
        action: "import_xml",
        deviceName: args.deviceName || "",
        importPath: tmpXml,
        conflictMode: args.conflictMode || "overwrite",
        scopeNodes: ["编程"],
      });
      invalidateXmlCache();
      return { ...res, generatedXml: tmpXml, reminder: "请继续调用 ifa_compile 验证编译结果。" };
    }

    case "ifa_write_action": {
      const rawParent = await resolveRawParentPouXml({ deviceName: args.deviceName, parentPou: args.parentPou });
      let xml = "";
      let resolvedParent;
      if (rawParent) {
        const frag = buildActionFragment({
          parentPou: args.parentPou,
          parentType: args.parentType || rawParent.parentType,
          parentGuid: rawParent.parentGuid,
          name: args.name,
          implementation: args.implementation || "",
          folderPath: rawParent.folderPath,
          folderGuids: rawParent.folderGuids,
          deviceName: rawParent.deviceName,
          deviceGuid: rawParent.deviceGuid,
          progGuid: rawParent.progGuid,
        });
        xml = buildPouMemberUpsertXml({
          rawPouContext: rawParent,
          upserts: [{ kind: "action", name: args.name, xml: frag }],
          productName: `iFA_MCP_${args.parentPou}_${args.name}`,
        });
        resolvedParent = {
          parentPou: args.parentPou,
          parentType: rawParent.parentType,
          folderPath: rawParent.folderPath,
          mode: "parent_pou_upsert",
          preservedSiblings: rawParent.siblingMembers.length,
        };
      } else {
        const ctx = await resolveProjectContext({
          deviceName: args.deviceName,
          parentPou: args.parentPou,
          folderPath: args.folderPath || "",
          parentType: args.parentType || "",
        });
        xml = buildActionXml({
          parentPou: args.parentPou,
          parentType: ctx.parentType,
          parentGuid: ctx.parentGuid,
          name: args.name,
          implementation: args.implementation || "",
          folderPath: ctx.folderPath,
          deviceName: ctx.deviceName,
          deviceGuid: ctx.deviceGuid,
          progGuid: ctx.progGuid,
        });
        resolvedParent = { parentPou: args.parentPou, parentType: ctx.parentType, folderPath: ctx.folderPath, mode: "standalone_fallback" };
      }
      const tmpXml = path.join(CACHE_DIR, `import_act_${args.parentPou}_${args.name}_${Date.now()}.xml`);
      fs.writeFileSync(tmpXml, xml, "utf8");
      const res = await runBridge({
        action: "import_xml",
        deviceName: args.deviceName || "",
        importPath: tmpXml,
        conflictMode: args.conflictMode || "overwrite",
        scopeNodes: ["编程"],
      });
      invalidateXmlCache();
      return { ...res, resolvedParent, generatedXml: tmpXml };
    }

    case "ifa_write_method": {
      const rawParent = await resolveRawParentPouXml({ deviceName: args.deviceName, parentPou: args.parentPou });
      let xml = "";
      let resolvedParent;
      if (rawParent) {
        const frag = buildMethodFragment({
          parentPou: args.parentPou,
          parentType: rawParent.parentType,
          parentGuid: rawParent.parentGuid,
          name: args.name,
          accessModifier: args.accessModifier || "Public",
          returnType: args.returnType || "",
          declaration: args.declaration || "",
          implementation: args.implementation || "",
          folderPath: rawParent.folderPath,
          folderGuids: rawParent.folderGuids,
          deviceName: rawParent.deviceName,
          deviceGuid: rawParent.deviceGuid,
          progGuid: rawParent.progGuid,
        });
        xml = buildPouMemberUpsertXml({
          rawPouContext: rawParent,
          upserts: [{ kind: "method", name: args.name, xml: frag }],
          productName: `iFA_MCP_${args.parentPou}_${args.name}`,
        });
        resolvedParent = {
          parentPou: args.parentPou,
          parentType: rawParent.parentType,
          folderPath: rawParent.folderPath,
          mode: "parent_pou_upsert",
          preservedSiblings: rawParent.siblingMembers.length,
        };
      } else {
        const ctx = await resolveProjectContext({
          deviceName: args.deviceName,
          parentPou: args.parentPou,
          folderPath: args.folderPath || "",
          parentType: "Logic_FB",
        });
        xml = buildMethodXml({
          parentPou: args.parentPou,
          parentType: ctx.parentType,
          parentGuid: ctx.parentGuid,
          name: args.name,
          accessModifier: args.accessModifier || "Public",
          returnType: args.returnType || "",
          declaration: args.declaration || "",
          implementation: args.implementation || "",
          folderPath: ctx.folderPath,
          deviceName: ctx.deviceName,
          deviceGuid: ctx.deviceGuid,
          progGuid: ctx.progGuid,
        });
        resolvedParent = { parentPou: args.parentPou, folderPath: ctx.folderPath, mode: "standalone_fallback" };
      }
      const tmpXml = path.join(CACHE_DIR, `import_meth_${args.parentPou}_${args.name}_${Date.now()}.xml`);
      fs.writeFileSync(tmpXml, xml, "utf8");
      const res = await runBridge({
        action: "import_xml",
        deviceName: args.deviceName || "",
        importPath: tmpXml,
        conflictMode: args.conflictMode || "overwrite",
        scopeNodes: ["编程"],
      });
      invalidateXmlCache();
      return { ...res, resolvedParent, generatedXml: tmpXml };
    }

    case "ifa_write_property": {
      const rawParent = await resolveRawParentPouXml({ deviceName: args.deviceName, parentPou: args.parentPou });
      let xml = "";
      let resolvedParent;
      if (rawParent) {
        const frag = buildPropertyFragment({
          parentPou: args.parentPou,
          parentType: rawParent.parentType,
          parentGuid: rawParent.parentGuid,
          name: args.name,
          returnType: args.returnType || "BOOL",
          accessModifier: args.accessModifier || "Public",
          hasGet: args.hasGet !== false,
          getCode: args.getCode || "",
          hasSet: args.hasSet !== false,
          setCode: args.setCode || "",
          folderPath: rawParent.folderPath,
          folderGuids: rawParent.folderGuids,
          deviceName: rawParent.deviceName,
          deviceGuid: rawParent.deviceGuid,
          progGuid: rawParent.progGuid,
        });
        xml = buildPouMemberUpsertXml({
          rawPouContext: rawParent,
          upserts: [{ kind: "property", name: args.name, xml: frag }],
          productName: `iFA_MCP_${args.parentPou}_${args.name}`,
        });
        resolvedParent = {
          parentPou: args.parentPou,
          parentType: rawParent.parentType,
          folderPath: rawParent.folderPath,
          mode: "parent_pou_upsert",
          preservedSiblings: rawParent.siblingMembers.length,
        };
      } else {
        const ctx = await resolveProjectContext({
          deviceName: args.deviceName,
          parentPou: args.parentPou,
          folderPath: args.folderPath || "",
          parentType: "Logic_FB",
        });
        xml = buildPropertyXml({
          parentPou: args.parentPou,
          parentType: ctx.parentType,
          parentGuid: ctx.parentGuid,
          name: args.name,
          returnType: args.returnType || "BOOL",
          accessModifier: args.accessModifier || "Public",
          hasGet: args.hasGet !== false,
          getCode: args.getCode || "",
          hasSet: args.hasSet !== false,
          setCode: args.setCode || "",
          folderPath: ctx.folderPath,
          deviceName: ctx.deviceName,
          deviceGuid: ctx.deviceGuid,
          progGuid: ctx.progGuid,
        });
        resolvedParent = { parentPou: args.parentPou, folderPath: ctx.folderPath, mode: "standalone_fallback" };
      }
      const tmpXml = path.join(CACHE_DIR, `import_prop_${args.parentPou}_${args.name}_${Date.now()}.xml`);
      fs.writeFileSync(tmpXml, xml, "utf8");
      const res = await runBridge({
        action: "import_xml",
        deviceName: args.deviceName || "",
        importPath: tmpXml,
        conflictMode: args.conflictMode || "overwrite",
        scopeNodes: ["编程"],
      });
      invalidateXmlCache();
      return { ...res, resolvedParent, generatedXml: tmpXml };
    }

    case "ifa_write_task": {
      const ctx = await resolveProjectContext({ deviceName: args.deviceName });
      const xml = buildTaskXml({
        name: args.name || "MainTask",
        pouInstances: args.pouInstances || [],
        priority: args.priority ?? 2,
        kindOfTask: args.kindOfTask || "Cyclic",
        interval: args.interval ?? 4,
        intervalUnit: args.intervalUnit || "ms",
        watchdogEnabled: Boolean(args.watchdogEnabled),
        watchdogTime: args.watchdogTime ?? 0,
        deviceName: ctx.deviceName,
        deviceGuid: ctx.deviceGuid,
        taskMgrGuid: ctx.taskMgrGuid,
      });
      const tmpXml = path.join(CACHE_DIR, `import_task_${args.name}_${Date.now()}.xml`);
      fs.writeFileSync(tmpXml, xml, "utf8");
      const res = await runBridge({
        action: "import_xml",
        deviceName: args.deviceName || "",
        importPath: tmpXml,
        conflictMode: args.conflictMode || "overwrite",
        scopeNodes: ["任务配置"],
      });
      invalidateXmlCache();
      return { ...res, generatedXml: tmpXml };
    }

    case "ifa_write_bundle": {
      const ctx = await resolveProjectContext({ deviceName: args.deviceName });
      const duts = args.duts || [];
      const gvls = args.gvls || [];
      const pous = args.pous || [];
      const tasks = args.tasks || [];

      // Enrich actions/methods/properties whose parentPou is NOT inside this bundle (existing in project)
      const bundlePouNames = new Set(pous.map((p) => String(p.name || "").toLowerCase()));
      const enrichExternal = async (arr, defaultParentType) => {
        const out = [];
        for (const item of arr || []) {
          if (bundlePouNames.has(String(item.parentPou || "").toLowerCase())) {
            out.push(item);
          } else {
            const pctx = await resolveProjectContext({
              deviceName: args.deviceName,
              parentPou: item.parentPou,
              folderPath: item.folderPath || "",
              parentType: item.parentType || "",
            });
            out.push({
              ...item,
              parentType: pctx.parentType || defaultParentType,
              parentGuid: pctx.parentGuid,
              folderPath: pctx.folderPath,
            });
          }
        }
        return out;
      };

      const actions = await enrichExternal(args.actions, "Logic_FB");
      const methods = await enrichExternal(args.methods, "Logic_FB");
      const properties = await enrichExternal(args.properties, "Logic_FB");

      const xml = buildBundleXml({
        duts,
        gvls,
        pous,
        actions,
        methods,
        properties,
        tasks,
        deviceName: ctx.deviceName,
        deviceGuid: ctx.deviceGuid,
        progGuid: ctx.progGuid,
        taskMgrGuid: ctx.taskMgrGuid,
      });

      const tmpXml = path.join(CACHE_DIR, `import_bundle_${Date.now()}.xml`);
      fs.writeFileSync(tmpXml, xml, "utf8");

      const scopeNodes = [];
      if (duts.length + gvls.length + pous.length + actions.length + methods.length + properties.length > 0) {
        scopeNodes.push("编程");
      }
      if (tasks.length > 0) {
        scopeNodes.push("任务配置");
      }
      if (scopeNodes.length === 0) {
        throw new Error("ifa_write_bundle 至少需要提供一个对象（duts/gvls/pous/actions/methods/properties/tasks）。");
      }

      const res = await runBridge(
        {
          action: "import_xml",
          deviceName: args.deviceName || "",
          importPath: tmpXml,
          conflictMode: args.conflictMode || "overwrite",
          scopeNodes,
        },
        180000
      );

      for (const p of pous) {
        rememberPouMeta({
          name: p.name,
          pouType: p.pouType || "program",
          folderPath: p.folderPath || "",
          deviceName: ctx.deviceName,
        });
      }
      invalidateXmlCache();
      return {
        ...res,
        counts: {
          duts: duts.length,
          gvls: gvls.length,
          pous: pous.length,
          actions: actions.length,
          methods: methods.length,
          properties: properties.length,
          tasks: tasks.length,
        },
        generatedXml: tmpXml,
        reminder: "请继续调用 ifa_compile 验证整个模块的编译结果。",
      };
    }

    case "ifa_import_xml": {
      const scopeNodes =
        Array.isArray(args.scopeNodes) && args.scopeNodes.length > 0 ? args.scopeNodes : ["编程"];
      const res = await runBridge(
        {
          action: "import_xml",
          deviceName: args.deviceName || "",
          importPath: args.importPath,
          conflictMode: args.conflictMode || "overwrite",
          scopeNodes,
        },
        180000
      );
      invalidateXmlCache();
      return res;
    }

    // --- Group D ---
    case "ifa_compile":
      return await runBridge(
        {
          action: "compile",
          deviceName: args.deviceName || "",
          isHmi: Boolean(args.isHmi),
          rebuild: Boolean(args.rebuild),
          timeoutSec: args.timeoutSec || 60,
        },
        ((args.timeoutSec || 60) + 25) * 1000
      );

    case "ifa_get_diagnostics":
      return await runBridge({ action: "diagnostics" });

    case "ifa_export_io_mapping":
      return await runBridge({
        action: "export_io_mapping",
        deviceName: args.deviceName || "",
        exportPath: args.exportPath,
      });

    case "ifa_sim_control":
      return await runBridge({
        action: "sim_control",
        command: args.command,
        deviceName: args.deviceName || "",
      });

    // --- Group E: HMI ---
    case "ifa_hmi_tree":
      return await runBridge({
        action: "hmi_tree",
        hmiName: args.hmiName || "",
        expandSubnodes: args.expandSubnodes !== false,
      });

    case "ifa_hmi_add_screen":
      return await runBridge({
        action: "hmi_add_item",
        hmiName: args.hmiName || "",
        parentNode: "画面",
        menuItem: args.isGroup ? "添加组" : "添加画面",
      });

    case "ifa_hmi_add_script":
      return await runBridge({
        action: "hmi_add_item",
        hmiName: args.hmiName || "",
        parentNode: "脚本",
        menuItem: args.isGroup ? "添加组" : "添加脚本",
      });

    case "ifa_hmi_sync_plc_vars":
      return await runBridge({
        action: "hmi_sync_plc_vars",
        hmiName: args.hmiName || "",
      });

    case "ifa_hmi_variables": {
      if (args.mode === "export") {
        const outPath =
          args.xlsxPath ||
          path.join(CACHE_DIR, `hmi_vars_export_${Date.now()}_${crypto.randomBytes(3).toString("hex")}.xlsx`);
        const res = await runBridge({
          action: "hmi_vars_export",
          hmiName: args.hmiName || "",
          exportPath: outPath,
        });
        const tables = [];
        const allVars = [];
        let headers = [];
        const tableList = Array.isArray(res.exportedTables) && res.exportedTables.length > 0
          ? res.exportedTables
          : [{ tableName: path.basename(res.exportPath, ".xlsx"), path: res.exportPath }];
        for (const tbl of tableList) {
          if (!tbl?.path || !fs.existsSync(tbl.path)) continue;
          const parsed = parseXlsxBuffer(fs.readFileSync(tbl.path));
          if (parsed.headers.length > headers.length) headers = parsed.headers;
          tables.push({ tableName: tbl.tableName, count: parsed.rows.length, path: tbl.path });
          for (const row of parsed.rows) {
            allVars.push({ _table: tbl.tableName, ...row });
          }
        }
        return {
          ...res,
          headers,
          tables,
          variableCount: allVars.length,
          variables: allVars,
        };
      }
      if (args.mode === "import") {
        let impPath = args.xlsxPath || "";
        if (Array.isArray(args.variables) && args.variables.length > 0) {
          if (!impPath) {
            const tblName = (args.tableName || "默认变量表").replace(/[\\/:*?"<>|]/g, "_");
            const subDir = path.join(CACHE_DIR, `hmi_imp_${Date.now()}`);
            fs.mkdirSync(subDir, { recursive: true });
            impPath = path.join(subDir, `${tblName}.xlsx`);
          }
          const buf = buildHmiVariablesXlsx(args.variables);
          fs.writeFileSync(impPath, buf);
        }
        if (!impPath || !fs.existsSync(impPath)) {
          throw new Error("mode='import' 必须传入非空 variables 数组或已存在的 xlsxPath 文件路径。");
        }
        const res = await runBridge({
          action: "hmi_vars_import",
          hmiName: args.hmiName || "",
          importPath: impPath,
        });
        return {
          ...res,
          importedCount: Array.isArray(args.variables) ? args.variables.length : undefined,
        };
      }
      throw new Error(`无效 mode: '${args.mode}'，仅支持 'export' 或 'import'。`);
    }

    case "ifa_hmi_compile":
      return await runBridge(
        {
          action: "compile",
          deviceName: args.hmiName || "",
          isHmi: true,
          rebuild: Boolean(args.rebuild),
          timeoutSec: args.timeoutSec || 60,
        },
        ((args.timeoutSec || 60) + 25) * 1000
      );

    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

// =============================================================================
// JSON-RPC 2.0 MCP Stdio Protocol Loop
// =============================================================================

function sendJson(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

async function handleRequest(req) {
  const { id, method, params } = req;

  if (method === "notifications/initialized" || method === "notifications/cancelled") {
    return;
  }

  try {
    if (method === "initialize") {
      sendJson({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: params?.protocolVersion || "2024-11-05",
          capabilities: {
            tools: { listChanged: false },
          },
          serverInfo: {
            name: "ifa-mcp",
            version: "2.0.0",
          },
          instructions: loadRulesText(),
        },
      });
      return;
    }

    if (method === "ping") {
      sendJson({ jsonrpc: "2.0", id, result: {} });
      return;
    }

    if (method === "tools/list") {
      sendJson({
        jsonrpc: "2.0",
        id,
        result: { tools: TOOLS },
      });
      return;
    }

    if (method === "tools/call") {
      const toolName = params?.name;
      const toolArgs = params?.arguments || {};
      try {
        const result = await handleToolCall(toolName, toolArgs);
        sendJson({
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
            isError: false,
          },
        });
      } catch (err) {
        sendJson({
          jsonrpc: "2.0",
          id,
          result: {
            content: [
              {
                type: "text",
                text: JSON.stringify({ ok: false, error: err?.message || String(err) }, null, 2),
              },
            ],
            isError: true,
          },
        });
      }
      return;
    }

    if (id !== undefined) {
      sendJson({
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Method not found: ${method}` },
      });
    }
  } catch (err) {
    if (id !== undefined) {
      sendJson({
        jsonrpc: "2.0",
        id,
        error: { code: -32603, message: err?.message || String(err) },
      });
    }
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    const req = JSON.parse(trimmed);
    handleRequest(req);
  } catch (err) {
    sendJson({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32700, message: `Parse error: ${err.message}` },
    });
  }
});
