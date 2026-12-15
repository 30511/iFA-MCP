/**
 * End-to-End V2.0 Test Suite A (Blank Project From Scratch):
 * Copies a user-provided blank iFA project to a temporary folder and builds a complete PLC + HMI project via MCP:
 *   1. Add PLC (EVO523-0808TN(TP)) + Add HMI (IT9070E)
 *   2. Atomic Bundle Deploy: 2 DUTs + GVL + FB + Action + Method + Property + PRG + MainTask binding
 *   3. Native PLC Rebuild -> assert 0 errors
 *   4. Full XML Export & Hardware/Task/OO readback verification
 *   5. HMI automation: tree, add screen, add script, import/export .xlsx variables, HMI compile
 *   6. Save project
 *
 * Usage:
 *   node examples/verify-e2e-v2-blank.mjs "C:\path\to\BlankProject.fasln"
 *   (or set env var IFA_BLANK_PROJECT)
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.resolve(__dirname, "..", "mcp", "server.mjs");
const BLANK_INPUT = process.argv[2] || process.env.IFA_BLANK_PROJECT || "";

if (!BLANK_INPUT || !fs.existsSync(BLANK_INPUT)) {
  console.error("Usage: node examples/verify-e2e-v2-blank.mjs <path-to-blank-project.fasln>");
  console.error("  Or set environment variable IFA_BLANK_PROJECT.");
  console.error("  The original blank project is never modified; a temp copy is created automatically.");
  process.exit(1);
}

const stat = fs.statSync(BLANK_INPUT);
const BLANK_SRC_DIR = stat.isFile() ? path.dirname(BLANK_INPUT) : BLANK_INPUT;
const FASLN_NAME = stat.isFile()
  ? path.basename(BLANK_INPUT)
  : fs.readdirSync(BLANK_SRC_DIR).find((f) => f.toLowerCase().endsWith(".fasln"));

if (!FASLN_NAME) {
  console.error("Could not find a .fasln file in:", BLANK_SRC_DIR);
  process.exit(1);
}

const BLANK_COPY = path.join(os.tmpdir(), `ifa-mcp-blank-e2e-${Date.now()}`);
const BLANK_FASLN = path.join(BLANK_COPY, FASLN_NAME);

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

copyDir(BLANK_SRC_DIR, BLANK_COPY);
console.log("[PREP] Fresh temp blank project copy ready:", BLANK_FASLN);

const child = spawn(process.execPath, [SERVER], { stdio: ["pipe", "pipe", "inherit"] });
const rl = readline.createInterface({ input: child.stdout });
let nextId = 1;
const pending = new Map();

rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  const p = pending.get(msg.id);
  if (p) {
    pending.delete(msg.id);
    p.resolve(msg);
  }
});

function rpc(method, params = {}) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
}

async function callTool(name, args = {}, allowError = false) {
  const t0 = Date.now();
  const res = await rpc("tools/call", { name, arguments: args });
  const ms = Date.now() - t0;
  const text = res.result?.content?.[0]?.text || "";
  const isErr = Boolean(res.result?.isError);
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text };
  }
  console.log(`\n[TOOL] ${name} (${ms} ms) ${isErr ? "ERROR" : "OK"}`);
  if (isErr && !allowError) {
    console.error("  Error:", data.error || text);
    throw new Error(`Tool ${name} failed: ${data.error || text}`);
  }
  return { isErr, data };
}

try {
  // 1. Handshake
  const init = await rpc("initialize", { protocolVersion: "2024-11-05", clientInfo: { name: "e2e-v2-blank", version: "2.0" } });
  console.log("[INIT]", init.result.serverInfo);
  const listed = await rpc("tools/list");
  console.log(`[TOOLS] Total exposed: ${listed.result.tools.length}`);
  if (listed.result.tools.length !== 36) {
    throw new Error(`Expected 36 tools, got ${listed.result.tools.length}`);
  }

  // 2. Launch on blank project copy
  const launchRes = await callTool("ifa_launch", { projectPath: BLANK_FASLN, timeoutSec: 55 });
  console.log("  Launch:", JSON.stringify(launchRes.data));

  const st0 = await callTool("ifa_status");
  console.log("  Initial visibleNodes:", st0.data.visibleNodes);

  // 3. Add PLC device
  const addPlc = await callTool("ifa_add_device", { category: "PLC", model: "EVO523-0808TN(TP)" });
  console.log("  Added PLC:", JSON.stringify(addPlc.data));

  // 4. Add HMI device
  const addHmi = await callTool("ifa_add_device", { category: "HMI", model: "IT9070E" });
  console.log("  Added HMI:", JSON.stringify(addHmi.data));

  // 5. Atomic Bundle Deploy: DUTs + GVL + FB + Action + Method + Property + PRG + MainTask
  const bundle = await callTool("ifa_write_bundle", {
    duts: [
      {
        name: "E_V2_Mode",
        folderPath: "DataTypes",
        code: `TYPE E_V2_Mode :
(
  eManual := 0, // 手动模式
  eAuto := 1,   // 自动模式
  eAlarm := 2   // 报警停机
);
END_TYPE`,
      },
      {
        name: "ST_V2_Station",
        folderPath: "DataTypes",
        code: `TYPE ST_V2_Station :
STRUCT
  xEnable : BOOL;           // 站使能
  eMode : E_V2_Mode;        // 当前模式
  iStep : INT;              // 当前步序
  diProductCount : DINT;    // 产量计数
  rTargetSpeed : REAL := 100.0; // 目标速度
END_STRUCT
END_TYPE`,
      },
    ],
    gvls: [
      {
        name: "GVL_V2_App",
        folderPath: "Globals",
        declaration: `VAR_GLOBAL
  stStation1 : ST_V2_Station; // 1号工站数据
  fbStation1 : FB_V2_Station; // 1号工站功能块实例
  xGlobalReset : BOOL;        // 全局复位命令
END_VAR`,
      },
    ],
    pous: [
      {
        name: "FB_V2_Station",
        pouType: "functionBlock",
        folderPath: "Blocks",
        declaration: `VAR_INPUT
  xEnable : BOOL;
  eMode : E_V2_Mode;
END_VAR
VAR_OUTPUT
  xRunning : BOOL;
  diCount : DINT;
END_VAR
VAR
  iStep : INT := 0;
END_VAR`,
        implementation: `IF xEnable AND (eMode = E_V2_Mode.eAuto) THEN
  xRunning := TRUE;
  act_AutoStep();
ELSE
  xRunning := FALSE;
END_IF;`,
      },
      {
        name: "PRG_V2_Main",
        pouType: "program",
        folderPath: "Main",
        declaration: `VAR
  iCurrStep : INT;
  xResetOk : BOOL;
END_VAR`,
        implementation: `IF GVL_V2_App.xGlobalReset THEN
  xResetOk := GVL_V2_App.fbStation1.m_Reset(iInitStep := 0);
  GVL_V2_App.xGlobalReset := FALSE;
END_IF;

GVL_V2_App.fbStation1(
  xEnable := GVL_V2_App.stStation1.xEnable,
  eMode := GVL_V2_App.stStation1.eMode
);
iCurrStep := GVL_V2_App.fbStation1.p_Step;
GVL_V2_App.stStation1.iStep := iCurrStep;
GVL_V2_App.stStation1.diProductCount := GVL_V2_App.fbStation1.diCount;`,
      },
    ],
    actions: [
      {
        parentPou: "FB_V2_Station",
        name: "act_AutoStep",
        implementation: `CASE iStep OF
  0:
    iStep := 10;
  10:
    diCount := diCount + 1;
    iStep := 0;
END_CASE;`,
      },
    ],
    methods: [
      {
        parentPou: "FB_V2_Station",
        name: "m_Reset",
        accessModifier: "Public",
        returnType: "BOOL",
        declaration: `VAR_INPUT
  iInitStep : INT;
END_VAR`,
        implementation: `iStep := iInitStep;
diCount := 0;
m_Reset := TRUE;`,
      },
    ],
    properties: [
      {
        parentPou: "FB_V2_Station",
        name: "p_Step",
        returnType: "INT",
        accessModifier: "Public",
        hasGet: true,
        getCode: `p_Step := iStep;`,
        hasSet: true,
        setCode: `iStep := p_Step;`,
      },
    ],
    tasks: [
      {
        name: "MainTask",
        priority: 2,
        kindOfTask: "Cyclic",
        interval: 4,
        intervalUnit: "ms",
        pouInstances: ["PRG_V2_Main"],
      },
    ],
  });
  console.log("  Bundle counts:", JSON.stringify(bundle.data.counts), "dialogTexts:", bundle.data.dialogTexts);

  // 6. Native PLC Rebuild -> assert 0 errors
  const plcComp = await callTool("ifa_compile", { rebuild: true, timeoutSec: 75 });
  console.log("  PLC Compile:", plcComp.data.summary, "errors:", plcComp.data.errorCount, "warnings:", plcComp.data.warningCount);
  if (plcComp.data.errorCount !== 0) {
    console.log("  PLC Compile Messages:", JSON.stringify(plcComp.data.messages, null, 2));
    throw new Error(`Expected 0 PLC compile errors, got ${plcComp.data.errorCount}`);
  }

  // 7. Readback via full XML export + hardware/task + Action/Method/Property read
  const hw = await callTool("ifa_list_hardware", { refresh: true });
  console.log("  Tasks readback:", JSON.stringify(hw.data.tasks));
  console.log("  Hardware count:", hw.data.hardwareCount);

  const actRead = await callTool("ifa_read_action", { parentPou: "FB_V2_Station", name: "act_AutoStep" });
  console.log("  Read Action OK:", actRead.data.stCode.replace(/\s+/g, " ").slice(0, 100));

  const methRead = await callTool("ifa_read_method", { parentPou: "FB_V2_Station", name: "m_Reset" });
  console.log("  Read Method OK:", methRead.data.stCode.replace(/\s+/g, " ").slice(0, 100));

  const propRead = await callTool("ifa_read_property", { parentPou: "FB_V2_Station", name: "p_Step" });
  console.log("  Read Property OK:", propRead.data.stCode.replace(/\s+/g, " ").slice(0, 100));

  // 8. HMI Automation Suite
  const hmiTree = await callTool("ifa_hmi_tree", { expandSubnodes: true });
  console.log("  HMI tree visibleNodes:", hmiTree.data.visibleNodes.length);

  const addScr = await callTool("ifa_hmi_add_screen", {});
  console.log("  HMI add screen addedNodes:", addScr.data.addedNodes);

  const addScrpt = await callTool("ifa_hmi_add_script", {});
  console.log("  HMI add script addedNodes:", addScrpt.data.addedNodes);

  const hmiImp = await callTool(
    "ifa_hmi_variables",
    {
      mode: "import",
      tableName: "StationVars",
      variables: [
        { name: "HMI_StartBtn", dataType: "BOOL", sampleCycle: "1s", description: "启动按钮", initialValue: "FALSE" },
        { name: "HMI_SpeedSet", dataType: "REAL", sampleCycle: "1s", description: "速度设定", initialValue: "100" },
        { name: "HMI_ProdCount", dataType: "DINT", sampleCycle: "1s", description: "产量显示", initialValue: "0" },
      ],
    },
    true
  );
  console.log("  HMI import vars:", JSON.stringify({ ok: hmiImp.data.ok, dialogTexts: hmiImp.data.dialogTexts }));

  const hmiExp = await callTool(
    "ifa_hmi_variables",
    { mode: "export", xlsxPath: path.join(BLANK_COPY, "_hmi_vars_exported.xlsx") },
    true
  );
  console.log("  HMI export vars:", hmiExp.isErr ? hmiExp.data : { count: hmiExp.data.variableCount, tables: hmiExp.data.tables });

  const hmiComp = await callTool("ifa_hmi_compile", { rebuild: true, timeoutSec: 75 }, true);
  console.log("  HMI Compile:", hmiComp.isErr ? hmiComp.data : { summary: hmiComp.data.summary, errors: hmiComp.data.errorCount, warnings: hmiComp.data.warningCount });

  // 9. Save freshly constructed PLC + HMI project
  const saved = await callTool("ifa_save");
  console.log("  Saved:", JSON.stringify(saved.data));
  console.log("\n=== SUITE A (BLANK PROJECT FROM SCRATCH) FINISHED ===");
  console.log("Built temp project preserved at:", BLANK_COPY);
} catch (err) {
  console.error("\n[SUITE A FAILED]", err.message);
  process.exitCode = 1;
} finally {
  child.stdin.end();
  child.kill();
}
