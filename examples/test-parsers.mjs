/**
 * Zero-dependency offline unit tests for iFA-MCP V2.0:
 *   1) Disk reader (`ProjectSummaryInfo.json` ZIP/JSON) using a synthesized temp fixture
 *   2) PLCopenXML v2.01 round-trip (DUT, GVL, POU, Action, Method, Property, Task, Bundle)
 *   3) Zero-dep HMI 24-column `.xlsx` variable table writer & reader round-trip
 *   4) Optional: if `IFA_TEST_PROJECT` or `IFA_TEST_XML` env vars are set, also validates them
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readProjectTreeFromDisk } from "../lib/disk-reader.mjs";
import {
  parsePlcOpenXml,
  renderPouAsSt,
  renderActionAsSt,
  renderMethodAsSt,
  renderPropertyAsSt,
  renderGvlAsSt,
  renderDutAsSt,
  buildBundleXml,
} from "../lib/plcopenxml.mjs";
import { buildZipBuffer, buildHmiVariablesXlsx, parseXlsxBuffer } from "../lib/xlsx-mini.mjs";

let passed = 0;
function assert(cond, msg) {
  if (!cond) throw new Error("ASSERTION FAILED: " + msg);
  passed++;
  console.log("  [PASS]", msg);
}

// 1. Self-contained Disk Reader Test (synthetic ProjectSummaryInfo.json ZIP fixture)
console.log("=== 1. Disk Reader Test (Synthetic ZIP Fixture) ===");
const tmpProjDir = fs.mkdtempSync(path.join(os.tmpdir(), "ifa-mcp-test-"));
try {
  const plcSub = path.join(tmpProjDir, "PLC", "11111111-2222-3333-4444-555555555555");
  fs.mkdirSync(plcSub, { recursive: true });
  fs.writeFileSync(path.join(tmpProjDir, "SampleProject.fasln"), "<Solution />", "utf8");

  const mockTree = {
    DeviceName: "Device",
    DeviceId: "11111111-2222-3333-4444-555555555555",
    ObjName: "Device",
    ObjType: "PLCRoot",
    ObjTypeDescription: "PLC",
    ObjGuid: "11111111-2222-3333-4444-555555555555",
    Children: [
      {
        ObjName: "编程",
        ObjType: "ProjectFilterFolder_eProgramming",
        ObjGuid: "22222222-2222-3333-4444-555555555555",
        Children: [
          {
            ObjName: "FB_Station",
            ObjType: "POUObject_FunctionBlock_ST",
            ObjTypeDescription: "FB",
            ObjGuid: "33333333-2222-3333-4444-555555555555",
            Children: [
              { ObjName: "act_Run", ObjType: "ActionObject_ST", ObjGuid: "44444444-2222-3333-4444-555555555555" },
            ],
          },
          { ObjName: "PRG_Main", ObjType: "POUObject_Program_ST", ObjTypeDescription: "PRG", ObjGuid: "55555555-2222-3333-4444-555555555555" },
        ],
      },
      {
        ObjName: "任务配置",
        ObjType: "TaskManage",
        ObjGuid: "66666666-2222-3333-4444-555555555555",
        Children: [
          { ObjName: "MainTask", ObjType: "Task", ObjGuid: "77777777-2222-3333-4444-555555555555" },
        ],
      },
    ],
  };
  const zipBuf = buildZipBuffer([
    { name: "ProjectSummaryInfo.json", data: JSON.stringify(mockTree) },
  ]);
  fs.writeFileSync(path.join(plcSub, "ProjectSummaryInfo.json"), zipBuf);

  const t0 = Date.now();
  const tree = readProjectTreeFromDisk(path.join(tmpProjDir, "SampleProject.fasln"));
  assert(tree.hasPlc && tree.devices.length === 1, `Disk tree parsed in ${Date.now() - t0} ms: ${tree.devices[0]?.totalNodes} nodes`);
  assert(tree.devices[0].nodes.some((n) => n.name === "FB_Station"), "Found FB_Station in synthetic tree");
  assert(tree.devices[0].nodes.some((n) => n.name === "MainTask" && n.type === "Task"), "Found MainTask in synthetic tree");
} finally {
  fs.rmSync(tmpProjDir, { recursive: true, force: true });
}

// 2. Atomic Multi-Object Bundle Round-Trip Test (DUT + GVL + POU + Action + Method + Property + Task)
console.log("\n=== 2. Atomic Multi-Object Bundle Round-Trip Test ===");
const bundleXml = buildBundleXml({
  duts: [
    { name: "ST_V2_Station", folderPath: "V2_Test", code: "TYPE ST_V2_Station : STRUCT xReady : BOOL; iStep : INT := 0; END_STRUCT END_TYPE" },
    { name: "E_V2_Mode", folderPath: "V2_Test", code: "TYPE E_V2_Mode : ( MANUAL := 0, AUTO := 1 ); END_TYPE" },
  ],
  gvls: [
    { name: "GVL_V2_Test", folderPath: "V2_Test", declaration: "VAR_GLOBAL\n g_stSta : ST_V2_Station; // 工站状态\nEND_VAR" },
  ],
  pous: [
    {
      name: "FB_V2_Unit",
      pouType: "functionBlock",
      folderPath: "V2_Test",
      declaration: "VAR_INPUT\n xEn : BOOL;\nEND_VAR\nVAR\n iCnt : DINT;\nEND_VAR",
      implementation: "IF xEn THEN act_Step(); END_IF;",
    },
  ],
  actions: [
    { parentPou: "FB_V2_Unit", parentType: "Logic_FB", folderPath: "V2_Test", name: "act_Step", implementation: "iCnt := iCnt + 1;" },
  ],
  methods: [
    { parentPou: "FB_V2_Unit", parentType: "Logic_FB", folderPath: "V2_Test", name: "m_Reset", accessModifier: "Public", returnType: "BOOL", declaration: "VAR_INPUT\n xForce : BOOL;\nEND_VAR", implementation: "IF xForce THEN iCnt := 0; END_IF;\nm_Reset := TRUE;" },
  ],
  properties: [
    { parentPou: "FB_V2_Unit", parentType: "Logic_FB", folderPath: "V2_Test", name: "p_Count", returnType: "DINT", accessModifier: "Public", getCode: "p_Count := iCnt;", setCode: "iCnt := p_Count;" },
  ],
  tasks: [
    { name: "MainTask", priority: 2, interval: 4, intervalUnit: "ms", pouInstances: ["PRG_V2_Main"] },
  ],
});
const bp = parsePlcOpenXml(bundleXml);
assert(bp.duts.length === 2, `Bundle DUTs=${bp.duts.length}`);
assert(bp.gvls.length === 1, `Bundle GVLs=${bp.gvls.length}`);
assert(bp.pous.length === 1, `Bundle POUs=${bp.pous.length}`);
assert(bp.actions.length === 1 && bp.actions[0].parentPou === "FB_V2_Unit", `Bundle Action=${bp.actions[0]?.parentPou}.${bp.actions[0]?.name}`);
assert(bp.methods.length === 1 && bp.methods[0].accessModifier === "Public" && bp.methods[0].returnType === "BOOL", `Bundle Method=${bp.methods[0]?.name}:${bp.methods[0]?.returnType}`);
assert(bp.properties.length === 1 && bp.properties[0].hasGet && bp.properties[0].hasSet, `Bundle Property=${bp.properties[0]?.name}:${bp.properties[0]?.returnType}`);
assert(bp.tasks.length === 1 && bp.tasks[0].pouInstances[0].name === "PRG_V2_Main", `Bundle Task=${bp.tasks[0]?.name}->${bp.tasks[0]?.pouInstances[0]?.name}`);
assert(renderPouAsSt(bp.pous[0]).includes("FB_V2_Unit"), "renderPouAsSt OK");
assert(renderActionAsSt(bp.actions[0]).includes("act_Step"), "renderActionAsSt OK");
assert(renderMethodAsSt(bp.methods[0]).includes("METHOD PUBLIC m_Reset : BOOL"), "renderMethodAsSt OK");
assert(renderPropertyAsSt(bp.properties[0]).includes("PROPERTY PUBLIC p_Count : DINT"), "renderPropertyAsSt OK");
assert(renderGvlAsSt(bp.gvls[0]).includes("g_stSta"), "renderGvlAsSt OK");
assert(renderDutAsSt(bp.duts[0]).includes("ST_V2_Station"), "renderDutAsSt OK");

// 3. Zero-Dep HMI Variable Table XLSX Round-Trip Test
console.log("\n=== 3. Zero-Dep HMI Variable Table XLSX Round-Trip Test ===");
const xlsxBuf = buildHmiVariablesXlsx([
  { name: "HMI_xStart", dataType: "BOOL", description: "主画面启动按钮", initialValue: "FALSE", sampleCycle: "200ms" },
  { name: "HMI_rSetVel", dataType: "LREAL", description: "轴目标速度", initialValue: "100.0" },
]);
const parsedXlsx = parseXlsxBuffer(xlsxBuf);
assert(parsedXlsx.headers.length === 24 && parsedXlsx.headers[0] === "名称", `XLSX 24 iFA headers verified`);
assert(parsedXlsx.rows.length === 2 && parsedXlsx.rows[0]["名称"] === "HMI_xStart" && parsedXlsx.rows[0]["描述"] === "主画面启动按钮", `XLSX rows round-tripped cleanly with UTF-8 Chinese`);

// 4. Optional local project / XML smoke check if env vars are provided
if (process.env.IFA_TEST_PROJECT && fs.existsSync(process.env.IFA_TEST_PROJECT)) {
  console.log("\n=== 4. Optional Local Project Tree Check ===");
  const localTree = readProjectTreeFromDisk(process.env.IFA_TEST_PROJECT);
  assert(localTree.hasPlc, `Local project parsed (${localTree.devices[0]?.totalNodes || 0} nodes)`);
}
if (process.env.IFA_TEST_XML && fs.existsSync(process.env.IFA_TEST_XML)) {
  console.log("\n=== 5. Optional Local PLCopenXML Check ===");
  const localParsed = parsePlcOpenXml(fs.readFileSync(process.env.IFA_TEST_XML, "utf8"));
  assert(localParsed.pous.length >= 0, `Local XML parsed: POUs=${localParsed.pous.length}, Actions=${localParsed.actions.length}, Methods=${localParsed.methods.length}, Tasks=${localParsed.tasks.length}`);
}

console.log(`\nALL ${passed} OFFLINE PARSER & XLSX TESTS PASSED!`);
