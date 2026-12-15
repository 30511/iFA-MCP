/**
 * End-to-End V2.0 Test Suite B (Existing Industrial Project):
 * Tests advanced V2.0 tools on any existing iFA project copy containing a PLC (and optionally HMI):
 *   1. ifa_list_hardware (Tasks, Axes, Hardware modules)
 *   2. Write a demo FB + standalone ifa_write_action / ifa_write_method / ifa_write_property -> 0-error compile
 *   3. Read back Action / Method / Property + ifa_search_code across OO members
 *   4. ifa_export_io_mapping
 *   5. If HMI exists: ifa_hmi_tree + ifa_hmi_sync_plc_vars + ifa_hmi_variables(import & export) + ifa_hmi_compile
 *   6. ifa_save
 *
 * Usage:
 *   node examples/verify-e2e-v2-demo.mjs "C:\path\to\YourProjectCopy.fasln"
 *   (or set env var IFA_TEST_PROJECT)
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.resolve(__dirname, "..", "mcp", "server.mjs");
const PROJECT_FASLN = process.argv[2] || process.env.IFA_TEST_PROJECT || "";

if (!PROJECT_FASLN || !fs.existsSync(PROJECT_FASLN)) {
  console.error("Usage: node examples/verify-e2e-v2-demo.mjs <path-to-project-copy.fasln>");
  console.error("  Or set environment variable IFA_TEST_PROJECT to a safe test copy .fasln file.");
  process.exit(1);
}

const OUT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "ifa-mcp-demo-out-"));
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
  await rpc("initialize", { protocolVersion: "2024-11-05", clientInfo: { name: "e2e-v2-demo", version: "2.0" } });

  // 1. Launch on target project copy
  const launch = await callTool("ifa_launch", { projectPath: PROJECT_FASLN, timeoutSec: 55 });
  console.log("  Launch:", JSON.stringify({ pid: launch.data.pid, device: launch.data.defaultDevice, hmi: launch.data.defaultHmi }));

  // 2. Inspect Hardware, Tasks & Axes
  const hw = await callTool("ifa_list_hardware");
  console.log("  Tasks:", hw.data.taskCount, hw.data.tasks.map((t) => `${t.name}(${t.interval}${t.intervalUnit}->${t.pouInstances.map((p) => p.name).join(",")})`));
  console.log("  Axes:", hw.data.axisCount, hw.data.axes.map((a) => `${a.name}[${a.connectDeviceName || ""}]`));
  console.log("  Hardware nodes:", hw.data.hardwareCount);

  // 3. Create a self-contained demo FB + GVL, then attach standalone Action / Method / Property
  await callTool("ifa_write_pou", {
    name: "FB_MCP_DemoAxis",
    pouType: "functionBlock",
    folderPath: "MCP_Demo",
    declaration: `VAR_INPUT
  xEnable : BOOL;
  rTargetRpm : REAL;
END_VAR
VAR_OUTPUT
  xRunning : BOOL;
  rActualRpm : REAL;
END_VAR`,
    implementation: `IF xEnable THEN
  xRunning := TRUE;
  rActualRpm := rTargetRpm;
  act_SelfCheck();
ELSE
  xRunning := FALSE;
  rActualRpm := 0.0;
END_IF;`,
  });

  await callTool("ifa_write_gvl", {
    name: "GVL_MCP_DemoAxis",
    folderPath: "MCP_Demo",
    declaration: `VAR_GLOBAL
  g_fbMcpDemoAxis : FB_MCP_DemoAxis; // 示例功能块实例
END_VAR`,
  });

  const wAct = await callTool("ifa_write_action", {
    parentPou: "FB_MCP_DemoAxis",
    name: "act_SelfCheck",
    implementation: `IF rTargetRpm < 0.0 THEN\n  rActualRpm := 0.0;\nEND_IF;`,
  });
  console.log("  Write Action:", wAct.data.dialogTexts, "resolvedParent:", wAct.data.resolvedParent);

  const wMeth = await callTool("ifa_write_method", {
    parentPou: "FB_MCP_DemoAxis",
    name: "m_ClearFault",
    accessModifier: "Public",
    returnType: "BOOL",
    declaration: `VAR_INPUT\n  xForce : BOOL;\nEND_VAR`,
    implementation: `IF xForce THEN\n  xRunning := FALSE;\n  m_ClearFault := TRUE;\nELSE\n  m_ClearFault := FALSE;\nEND_IF;`,
  });
  console.log("  Write Method:", wMeth.data.dialogTexts);

  const wProp = await callTool("ifa_write_property", {
    parentPou: "FB_MCP_DemoAxis",
    name: "p_Running",
    returnType: "BOOL",
    accessModifier: "Public",
    hasGet: true,
    getCode: `p_Running := xRunning;`,
    hasSet: false,
  });
  console.log("  Write Property:", wProp.data.dialogTexts);

  // 4. Compile PLC to verify standalone OO writes compile cleanly
  const comp = await callTool("ifa_compile", { rebuild: true, timeoutSec: 90 });
  console.log("  PLC Rebuild:", comp.data.summary, "errors:", comp.data.errorCount, "warnings:", comp.data.warningCount);
  if (comp.data.errorCount !== 0) {
    console.log("  Errors:", JSON.stringify(comp.data.messages.slice(0, 10), null, 2));
    throw new Error(`PLC Rebuild failed with ${comp.data.errorCount} errors`);
  }

  // 5. Read back Action / Method / Property + Search across OO members
  const act = await callTool("ifa_read_action", { parentPou: "FB_MCP_DemoAxis", name: "act_SelfCheck", refresh: true });
  console.log("  Read Action OK:", act.data.stCode.replace(/\s+/g, " ").slice(0, 80));

  const meth = await callTool("ifa_read_method", { parentPou: "FB_MCP_DemoAxis", name: "m_ClearFault" });
  console.log("  Read Method OK:", meth.data.stCode.replace(/\s+/g, " ").slice(0, 80));

  const prop = await callTool("ifa_read_property", { parentPou: "FB_MCP_DemoAxis", name: "p_Running" });
  console.log("  Read Property OK:", prop.data.stCode.replace(/\s+/g, " ").slice(0, 80));

  const srch = await callTool("ifa_search_code", { query: "m_ClearFault", maxMatches: 10 });
  console.log("  Search 'm_ClearFault' matches:", srch.data.matchCount);

  // 6. Export IO Mapping
  const ioExp = await callTool("ifa_export_io_mapping", { exportPath: path.join(OUT_DIR, "io_mapping_export.xlsx") }, true);
  console.log("  Export IO Mapping:", JSON.stringify(ioExp.data));

  // 7. If the project includes an HMI device, verify HMI automation tools
  const st = await callTool("ifa_status");
  if (st.data.defaultHmi) {
    const hmiTree = await callTool("ifa_hmi_tree", { expandSubnodes: true });
    console.log("  HMI Tree count:", hmiTree.data.visibleNodes.length);

    const hmiSync = await callTool("ifa_hmi_sync_plc_vars", {}, true);
    console.log("  HMI Sync PLC Vars:", JSON.stringify({ ok: hmiSync.data.ok, clicked: hmiSync.data.clickedButton }));

    const hmiImp = await callTool("ifa_hmi_variables", {
      mode: "import",
      tableName: "MCP_Demo_Vars",
      variables: [
        { name: "MCP_RunCmd", dataType: "BOOL", sampleCycle: "1s", description: "启停命令", initialValue: "FALSE" },
        { name: "MCP_SpeedSp", dataType: "REAL", sampleCycle: "1s", description: "速度设定", initialValue: "150" },
      ],
    }, true);
    console.log("  HMI Variables Import:", JSON.stringify({ ok: hmiImp.data.ok, dialogTexts: hmiImp.data.dialogTexts }));

    const hmiVars = await callTool("ifa_hmi_variables", { mode: "export", xlsxPath: path.join(OUT_DIR, "hmi_vars.xlsx") }, true);
    console.log("  HMI Variables Export:", hmiVars.isErr ? hmiVars.data : { count: hmiVars.data.variableCount, tables: hmiVars.data.tables });

    const hmiComp = await callTool("ifa_hmi_compile", { rebuild: false, timeoutSec: 75 }, true);
    console.log("  HMI Compile:", hmiComp.isErr ? hmiComp.data : { summary: hmiComp.data.summary, errors: hmiComp.data.errorCount, warnings: hmiComp.data.warningCount });
  } else {
    console.log("  [INFO] No HMI device found in project; skipping HMI checks.");
  }

  const saved = await callTool("ifa_save");
  console.log("  Saved:", JSON.stringify(saved.data));
  console.log("\n=== SUITE B (EXISTING INDUSTRIAL PROJECT) FINISHED ===");
} catch (err) {
  console.error("\n[SUITE B FAILED]", err.message);
  process.exitCode = 1;
} finally {
  child.stdin.end();
  child.kill();
}
