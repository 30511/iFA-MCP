/**
 * End-to-End MCP Protocol Verification Suite (Basic Write -> Error Catch -> Fix -> Compile -> Save)
 *
 * Usage:
 *   node examples/verify-e2e.mjs "C:\path\to\YourTestProjectCopy.fasln"
 *   (or set env var IFA_TEST_PROJECT)
 *
 * Note: Target project should already contain at least one PLC device (use a test copy!).
 */

import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_PATH = path.resolve(__dirname, "..", "mcp", "server.mjs");
const TEST_PROJECT = process.argv[2] || process.env.IFA_TEST_PROJECT || "";

if (!TEST_PROJECT || !fs.existsSync(TEST_PROJECT)) {
  console.error("Usage: node examples/verify-e2e.mjs <path-to-test-copy.fasln>");
  console.error("  Or set environment variable IFA_TEST_PROJECT to a safe test copy .fasln file.");
  process.exit(1);
}

const server = spawn(process.execPath, [SERVER_PATH], { stdio: ["pipe", "pipe", "pipe"] });
server.stderr.on("data", (d) => process.stderr.write("[server stderr] " + d.toString("utf8")));

const rl = readline.createInterface({ input: server.stdout });
const pending = new Map();
let nextId = 1;

rl.on("line", (line) => {
  const s = line.trim();
  if (!s) return;
  const msg = JSON.parse(s);
  if (msg.id !== undefined && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) reject(new Error(JSON.stringify(msg.error)));
    else resolve(msg.result);
  }
});

function rpc(method, params = {}) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    server.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
}

async function callTool(name, args = {}) {
  console.log(`\n>>> MCP tools/call: ${name}`);
  const res = await rpc("tools/call", { name, arguments: args });
  const text = res.content?.[0]?.text || "{}";
  const obj = JSON.parse(text);
  if (res.isError) {
    throw new Error(`Tool ${name} returned error: ${obj.error || text}`);
  }
  return obj;
}

function assert(cond, msg) {
  if (!cond) throw new Error("ASSERTION FAILED: " + msg);
  console.log("  [PASS]", msg);
}

async function main() {
  try {
    // 1. Initialize & list tools
    const init = await rpc("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "verify-e2e", version: "2.0.0" },
    });
    assert(init.serverInfo?.name === "ifa-mcp", `Server initialized: ${init.serverInfo?.name} v${init.serverInfo?.version}`);
    assert(init.instructions?.includes("安全红线"), "IRON-RULES injected into MCP instructions");

    const list = await rpc("tools/list", {});
    assert(list.tools?.length === 36, `Exposed ${list.tools?.length} MCP tools`);

    // 2. Launch iFA on test project copy
    const launched = await callTool("ifa_launch", { projectPath: TEST_PROJECT, timeoutSec: 60 });
    assert(launched.ok && launched.pid > 0, `iFA running PID=${launched.pid}, device=${launched.defaultDevice || "(reused)"}`);

    // 3. Status + Disk Project Tree
    const st = await callTool("ifa_status");
    assert(st.running && Boolean(st.defaultDevice), `Active project: ${st.projectPath}, device: ${st.defaultDevice}`);

    const tree = await callTool("ifa_project_tree", {});
    assert(tree.hasPlc && tree.devices.length >= 1, `Disk tree read: ${tree.devices[0]?.totalNodes || 0} nodes`);

    // 4. Write DUT + buggy FB + GVL (intentional syntax error to prove real compiler error detection!)
    const dutRes = await callTool("ifa_write_dut", {
      name: "ST_MCP_Motor",
      folderPath: "MCP_Demo",
      code: `TYPE ST_MCP_Motor :
STRUCT
    xEnable : BOOL; // 使能命令
    xRunning : BOOL; // 运行反馈
    iFaultCode : INT := 0; // 故障码
END_STRUCT
END_TYPE`,
    });
    assert(dutRes.ok, "Imported DUT ST_MCP_Motor");

    const badFbRes = await callTool("ifa_write_pou", {
      name: "FB_MCP_MotorCtrl",
      pouType: "functionBlock",
      folderPath: "MCP_Demo",
      declaration: `VAR_INPUT
    xStart : BOOL; // 启动信号
    xStop : BOOL; // 停止信号
END_VAR
VAR_OUTPUT
    xMotorOut : BOOL; // 电机输出
END_VAR`,
      implementation: `IF xStart AND NOT xStop THEN
    xMotorOut := xUndefinedBugVar;
ELSE
    xMotorOut := FALSE;
END_IF;`,
    });
    assert(badFbRes.ok, "Imported buggy FB_MCP_MotorCtrl (testing compiler error detection)");

    const gvlRes = await callTool("ifa_write_gvl", {
      name: "GVL_MCP_Demo",
      folderPath: "MCP_Demo",
      declaration: `VAR_GLOBAL
    g_stMcpMotor : ST_MCP_Motor; // 演示电机结构体
    g_fbMcpMotor : FB_MCP_MotorCtrl; // 实例化功能块确保参与编译
END_VAR`,
    });
    assert(gvlRes.ok, "Imported GVL GVL_MCP_Demo");

    // 5. Compile -> expect compiler OR precheck to catch the undefined variable error
    const badComp = await callTool("ifa_compile", { rebuild: true });
    console.log("  [INFO] Buggy compile summary:", badComp.summary, "errors:", badComp.errorCount, "warnings:", badComp.warningCount);
    const compileHits = (badComp.messages || []).filter((m) => /xUndefinedBugVar|未定义|错误/.test(String(m.Description || "")));
    const precheckHits = (badComp.precheck || []).filter((m) => /FB_MCP_MotorCtrl|xUndefinedBugVar/.test(JSON.stringify(m)));
    assert(
      badComp.errorCount >= 1 || compileHits.length >= 1 || precheckHits.length >= 1,
      `Detected intentional bug! errorCount=${badComp.errorCount}, compileHits=${compileHits.length}`
    );

    // 6. Auto-fix via overwrite import -> recompile -> expect 0 errors
    const fixFbRes = await callTool("ifa_write_pou", {
      name: "FB_MCP_MotorCtrl",
      pouType: "functionBlock",
      folderPath: "MCP_Demo",
      conflictMode: "overwrite",
      declaration: `VAR_INPUT
    xStart : BOOL; // 启动信号
    xStop : BOOL; // 停止信号
END_VAR
VAR_OUTPUT
    xMotorOut : BOOL; // 电机输出
END_VAR`,
      implementation: `IF xStart AND NOT xStop THEN
    xMotorOut := TRUE;
ELSE
    xMotorOut := FALSE;
END_IF;`,
    });
    assert(fixFbRes.ok, "Overwrote fixed FB_MCP_MotorCtrl");

    const goodComp = await callTool("ifa_compile", { rebuild: true });
    console.log("  [INFO] Fixed compile summary:", goodComp.summary, "errors:", goodComp.errorCount, "warnings:", goodComp.warningCount);
    assert(goodComp.errorCount === 0 && goodComp.success, `Recompile passed with 0 errors! (${goodComp.summary})`);

    // 7. Read back & search code
    const exp = await callTool("ifa_export_xml");
    assert(exp.counts.pous >= 1, `Exported XML: ${exp.counts.pous} POUs, ${exp.counts.duts} DUTs, ${exp.counts.gvls} GVLs`);
    const pouRead = await callTool("ifa_read_pou", { name: "FB_MCP_MotorCtrl" });
    assert(pouRead.stCode.includes("xMotorOut"), "Read back FB_MCP_MotorCtrl cleanly");
    const search = await callTool("ifa_search_code", { query: "g_fbMcpMotor" });
    assert(search.matchCount >= 1, `Search 'g_fbMcpMotor' found ${search.matchCount} hits`);

    // 8. Save project
    const saveRes = await callTool("ifa_save");
    assert(saveRes.ok, `Project saved (saved=${saveRes.saved})`);

    console.log("\n========================================================");
    console.log("  ALL END-TO-END iFA-MCP VERIFICATION CHECKS PASSED!!");
    console.log("========================================================");
  } finally {
    server.stdin.end();
    setTimeout(() => process.exit(0), 500);
  }
}

main().catch((err) => {
  console.error("\n[E2E VERIFICATION FAILED]", err);
  try { server.kill(); } catch {}
  process.exit(1);
});
