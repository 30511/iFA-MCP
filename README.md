# iFA-MCP V2.0.0 —— 汇川 iFA Evolution 全栈 AI 开发 MCP 服务端（36 工具）

面向 **汇川技术 iFA Evolution（实测版本 V1.5.3.5，兼容 V1.4.2.5+）** 的开源、零外部依赖 **Model Context Protocol (MCP)** 服务端。

V2.0 全面打通了 **“空白工程添设备（PLC + HMI）→ 面向对象 PLC 编程（POU / Action / Method / Property / GVL / DUT / Task）→ 原子批量部署 → 原生编译抓错自愈 → 硬件/轴/IO 巡检 → 本地仿真控制 → HMI 画面/脚本/变量表/编译自动化”** 全流程，使 AI 仅凭提示词即可构建模块化、面向对象的工业标准 PLC + HMI 工程骨架与核心控制逻辑。

## 一、核心特性

- **零外部依赖、开箱即用**：纯 Node.js ESM（Node ≥ 18）+ Windows 内置 PowerShell 5.1（无需 `npm install`）。
- **全后台零抢鼠标 + 跨屏/异 DPI/防误点校验**：
  - 所有树节点选择、展开/折叠（原生 `ExpandCollapsePattern`）、编译、保存、底部诊断抓取全部走 **WPF UI Automation（UIA）**，并开启 **Per-Monitor V2 DPI 感知**，最小化窗口优先无焦点恢复（`SW_SHOWNOACTIVATE`）；
  - 右键菜单与子菜单采用**全后台零鼠标架构**：① 优先纯后台 `ActivateBackgroundFocus` + UIA 选中 + `VK_APPS` 菜单键（**零鼠标、零抢前台窗口、防行内重命名**，即使 iFA 被其他窗口完全遮挡仍可稳定弹出菜单并用原生 `ExpandCollapsePattern` 展开子菜单，同时完整匹配 DevExpress WPF 的 `Button` 叶子项与 `MenuItem` 子菜单项）；② 回退到后台 `PostMessage` 消息右键（仍零鼠标）；③ 可通过环境变量 `IFA_NO_MOUSE=1` **彻底禁用**真实鼠标兜底，并在返回结果中附带 `mouseUsed` / `menuMethod` 状态字段。
- **完整面向对象 `PLCopenXML v2.01` 双向引擎（`lib/plcopenxml.mjs`）**：
  - 支持 `PRG`、`FB`、`FUN`、**`Action`**、**`Method`（含访问修饰符与返回值）**、**`Property`（Get/Set）**、`GVL`（完整支持 `VAR_GLOBAL` / `CONSTANT` / `RETAIN` 混合属性多节去重读写）、`STRUCT`、`ENUM`、**`Task`（扫描周期/优先级/看门狗/PRG 绑定）**、**`Axis`（只读）** 与 **`Hardware`（只读）**；
  - 单独调用 `ifa_write_action` / `ifa_write_method` / `ifa_write_property` 时，自动从工程 XML 无损提取父 `<pou>` 原始定义与既有兄弟成员合并导入，兼容含图形化 LD/FBD 的父块；
  - 支持 **`ifa_write_bundle` 原子级多对象一键批量导入**，自动维护嵌套 `<pathStructure>` 与真实对象 GUID。
- **零依赖官方规范 HMI `.xlsx` 引擎（`lib/xlsx-mini.mjs`）**：
  - 严格对齐 `Bin\Config\ExImport\VariableExImport.json` 官方 24 列规范，支持 HMI 变量表多表导出解析为 JSON 与 JSON 批量生成 `.xlsx` 自动导入。
- **毫秒级磁盘直读工程树（`lib/disk-reader.mjs`）**：5~10 ms 解析 `ProjectSummaryInfo.json`。
- **工业级安全铁律（`IRON-RULES.md`）**：永不暴露真机 PLC 下载工具，永不强杀已有 `iFA.exe`，写代码永不触碰硬件总线与伺服轴配置。

## 二、目录结构

```
iFA-MCP\
├── mcp\
│   └── server.mjs                # MCP Server v2.0.0 (JSON-RPC 2.0 over stdio, 36 工具)
├── lib\
│   ├── disk-reader.mjs           # 零界面磁盘直读 (ProjectSummaryInfo.json ZIP/JSON)
│   ├── plcopenxml.mjs            # PLCopenXML v2.01 全对象双向引擎 (POU/Action/Method/Property/GVL/DUT/Task/Axis/Hardware/Bundle)
│   └── xlsx-mini.mjs             # 零依赖 OOXML .xlsx 读写引擎 (官方 HMI 24 列变量表规范)
├── tools\
│   └── ifa-bridge.ps1            # 无鼠标 WPF UIA + Win32 自动化桥接器 (含设备添加、HMI、仿真、IO导出)
├── examples\
│   ├── test-parsers.mjs          # 离线单元测试 (磁盘树 + PLCopenXML 双向解析 + Bundle + XLSX，零外部依赖)
│   ├── verify-e2e.mjs            # V1.0 基础闭环验收脚本（写码→故意报错→抓错修复→0错编译→保存）
│   ├── verify-e2e-v2-blank.mjs   # V2.0 空白工程从零建站全流程验收 (添PLC+HMI→批量包→0错编译→HMI全套→保存)
│   └── verify-e2e-v2-demo.mjs    # V2.0 既有工业工程进阶工具全覆盖验收
├── IRON-RULES.md                 # 安全铁律与开发纪律
├── SKILL.md                      # V2.0 实战手册与能力边界说明
├── .mcp.json                     # 客户端 MCP 注册配置模板
└── README.md                     # 本文件
```

## 三、快速接入（Antigravity / Claude Code / Cursor）

将下方路径替换为你本机实际存放 `iFA-MCP` 的目录和 `iFA.exe` 安装路径（也可直接参考根目录模板 `.mcp.json`）：
- **Antigravity 全局配置路径**：`~/.gemini/config/mcp_config.json`（Windows 为 `%USERPROFILE%\.gemini\config\mcp_config.json`，写入后重启客户端或刷新 MCP 列表即可生效）

```json
{
  "mcpServers": {
    "ifa": {
      "command": "node",
      "args": [
        "C:\\path\\to\\iFA-MCP\\mcp\\server.mjs"
      ],
      "env": {
        "IFA_EXE_PATH": "C:\\Inovance\\iFA Evolution\\Bin\\iFA.exe",
        "IFA_NO_MOUSE": "1"
      }
    }
  }
}
```

> **提示**：
> - 如未显式配置 `IFA_EXE_PATH`，服务端会自动在常见安装路径（`C:\` / `D:\` / `E:\` 及 `Program Files` 下的 `Inovance\iFA Evolution\Bin\iFA.exe` 或 `iFA.exe`）中查找，也支持直接连接已手动打开的 `iFA.exe` 实例。
> - 设置 `"IFA_NO_MOUSE": "1"`（推荐）可严格禁止任何真实鼠标光标移动与前台窗口抢占；如需兼容极少数特殊界面环境，可将该变量移除或设为 `"0"`。

## 四、36 个 MCP 工具总览

### A. 会话与设备管理（6 个）
| 工具名 | 功能说明 |
|---|---|
| `ifa_rules` | 读取安全铁律 `IRON-RULES.md` |
| `ifa_status` | 检测 `iFA.exe` 状态、工程路径、PLC/HMI 设备列表、按钮使能与弹窗 |
| `ifa_launch` | 启动 `iFA.exe` 并打开 `.fasln`（已有实例则安全复用） |
| `ifa_save` | 纯 UIA 点击“保存项目” |
| `ifa_dialogs` | 列出或关闭普通提示弹窗 |
| `ifa_add_device` | 向工程（含空白工程）自动添加 `PLC`（如 `EVO523-0808TN(TP)`）、`HMI`（如 `IT9070E`）或 `PC系统` |

### B. 工程结构、硬件巡检与源码读取（11 个）
| 工具名 | 功能说明 |
|---|---|
| `ifa_project_tree` | 毫秒级直读磁盘 `ProjectSummaryInfo.json` 完整工程树 |
| `ifa_export_xml` | 无鼠标导出 `programming`（仅编程）或 `full`（全设备）PLCopenXML 并刷新缓存 |
| `ifa_list_objects` | 列出 POU / Action / Method / Property / GVL / DUT / Task 清单 |
| `ifa_list_hardware` | 读取全部任务配置（周期/优先级/挂载 PRG）、伺服轴（Axis）与硬件模块树 |
| `ifa_read_pou` | 读取 PRG / FB / FUN 完整 ST 源码及关联 OO 成员索引 |
| `ifa_read_action` | 读取指定 POU 下的 Action 源码 |
| `ifa_read_method` | 读取指定 FB 下的 Method 访问修饰符、签名与 ST 实现 |
| `ifa_read_property` | 读取指定 FB 下的 Property 返回类型与 Get/Set 代码 |
| `ifa_read_gvl` | 读取全局变量表 GVL 完整定义 |
| `ifa_read_dut` | 读取 STRUCT / ENUM 数据类型定义 |
| `ifa_search_code` | 全工程（含 POU / Action / Method / Property / GVL / DUT）关键字或正则搜索 |

### C. PLC 代码、面向对象成员、任务配置与原子批量写入（9 个）
| 工具名 | 功能说明 |
|---|---|
| `ifa_write_pou` | 新建或覆盖 PRG / FB / FUN |
| `ifa_write_gvl` | 新建或覆盖全局变量表 GVL |
| `ifa_write_dut` | 新建或覆盖 STRUCT / ENUM |
| `ifa_write_action` | 为指定 FB / PRG 添加或覆盖 Action（自动解析父路径与 GUID） |
| `ifa_write_method` | 为指定 FB 添加或覆盖 Method（Public/Private/Protected/Internal） |
| `ifa_write_property` | 为指定 FB 添加或覆盖 Property（支持 Get / Set 访问器） |
| `ifa_write_task` | 新建或更新任务配置（如 `MainTask` 周期、优先级、看门狗及绑定 PRG 列表） |
| `ifa_write_bundle` | **推荐**：单次原子导入任意组合的 DUTs + GVLs + POUs + Actions + Methods + Properties + Tasks |
| `ifa_import_xml` | 进阶批量导入任意 PLCopenXML v2.01 文件（支持自定义 `scopeNodes`） |

### D. 编译纠错、IO 映射与本地仿真（4 个）
| 工具名 | 功能说明 |
|---|---|
| `ifa_compile` | 触发 PLC（或 `isHmi=true` 触发 HMI）原生编译/重新编译，返回错误、警告、预检查与输出 |
| `ifa_get_diagnostics` | 读取底部“编译”、“预检查”、“输出”面板当前诊断 |
| `ifa_export_io_mapping` | 导出 PLC 硬件 IO 映射表 |
| `ifa_sim_control` | 本地仿真与 PC 运行系统控制（`start_sim` / `start_pc_runtime` / `run` / `stop` / `go_offline`） |

### E. HMI（View）自动化（6 个）
| 工具名 | 功能说明 |
|---|---|
| `ifa_hmi_tree` | 展开并读取 HMI 设备树（画面/变量/脚本/报警/配方/连接等） |
| `ifa_hmi_add_screen` | 在 HMI“画面”下添加新画面或画面组 |
| `ifa_hmi_add_script` | 在 HMI“脚本”下添加新脚本或脚本组 |
| `ifa_hmi_sync_plc_vars` | 触发 HMI“同步PLC变量”自动同步 PLC 符号 |
| `ifa_hmi_variables` | 官方 24 列 `.xlsx` 双向读写 HMI 变量表（`export` 自动合并解析全部变量表，`import` 支持指定 `tableName` 批量创建/更新变量） |
| `ifa_hmi_compile` | 触发 HMI 原生编译/重新编译并返回错误与警告 |

## 五、运行测试

```powershell
# 1. 离线解析与 XLSX 单元测试（完全独立运行，不启动 iFA）
node examples\test-parsers.mjs

# 2. V2.0 空白工程从零建站全闭环验收（传入任意空白 .fasln 路径，脚本会自动复制到临时目录测试，不改动原工程）
node examples\verify-e2e-v2-blank.mjs "C:\path\to\BlankProject.fasln"

# 3. V2.0 既有工业工程进阶工具验收（建议传入测试副本的 .fasln 路径）
node examples\verify-e2e-v2-demo.mjs "C:\path\to\YourProjectCopy.fasln"
```
