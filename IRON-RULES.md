# iFA-MCP V2.0 工程铁律与安全红线（IRON RULES）

本文件在 `iFA-MCP` 启动时自动注入 MCP `instructions`，所有接入的 AI 必须严格遵守：

## 1. 工业现场安全红线（最高优先级）
- **严禁自动下载到真实 PLC / 严禁在线篡改真机状态**：本 MCP 故意**不暴露**“下载到设备”、“完整下载”、“在线写真机寄存器”等高危动作；`ifa_sim_control` 仅限本地虚拟仿真与 PC 运行系统控制，一切真机下载与伺服使能必须由工程师本人在 iFA 界面核对后手动执行。
- **绝不覆盖硬件配置 / 伺服轴 / 总线拓扑**：所有代码写入工具（`ifa_write_pou` / `ifa_write_gvl` / `ifa_write_dut` / `ifa_write_action` / `ifa_write_method` / `ifa_write_property`）默认仅勾选 **`编程`** 节点；仅当显式调用 `ifa_write_task` 或在 `ifa_write_bundle` 中传入 `tasks` 时才勾选 **`任务配置`**，绝不触碰 `硬件配置` 或 `控制对象（轴）`。
- **绝不强杀已有 iFA 进程**：启动或连接时一律优先复用已运行的 `iFA.exe` 实例，避免丢失工程师未保存的修改。

## 2. 推荐标准开发闭环
### A. 从空白工程从零建站（推荐用原子批量包）
1. `ifa_launch` 打开工程 → `ifa_status` 确认设备列表。
2. 若为空白工程，先调用 `ifa_add_device` 添加 PLC（如 `EVO523-0808TN(TP)`）与 HMI（如 `IT9070E`）。
3. 优先使用 **`ifa_write_bundle`** 一次性原子写入整套关联模块（`duts` + `gvls` + `pous` + `actions` + `methods` + `properties` + `tasks`），减少弹窗次数并保证内部 GUID 与父子关系一致。
4. 调用 `ifa_compile(rebuild=true)` 验证编译结果，若有报错依据 `messages` 自动修错直至 `errorCount == 0`。
5. 如需 HMI，按需调用 `ifa_hmi_add_screen` / `ifa_hmi_add_script` / `ifa_hmi_sync_plc_vars` / `ifa_hmi_variables` / `ifa_hmi_compile`。
6. 全部通过后调用 `ifa_save` 保存工程。

### B. 在已有工业工程中增量开发
1. **先探测**：`ifa_project_tree`（毫秒级直读磁盘）+ `ifa_list_hardware`（摸清现有任务周期、轴与硬件）。
2. **先读后改**：用 `ifa_read_pou` / `ifa_read_action` / `ifa_read_method` / `ifa_read_property` / `ifa_read_gvl` / `ifa_read_dut` / `ifa_search_code` 查明既有接口。
3. **写完必编**：每次写入后必调 `ifa_compile` 验证；注意未被引用的孤立 FB 增量编译可能跳过检查，应在 GVL/PRG 中实例化或用 `rebuild: true`。
4. **验证后保存**：调用 `ifa_save`。

## 3. iFA Evolution 规范与避坑注意点
- **重名禁忌**：同一 PLC 设备下，`GVL`、`DUT`、`POU` 三者不可重名；推荐前缀 `ST_`、`E_`、`GVL_`、`FB_`、`FC_`、`PRG_`、`act_`、`m_`、`p_`。
- **Action/Method/Property 归属**：单独调用 `ifa_write_action` / `ifa_write_method` / `ifa_write_property` 时会自动反查父 POU 的真实文件夹路径与 GUID；若父 FB 尚未创建，请先建父 FB 或用 `ifa_write_bundle` 一起部署。
- **HMI 变量表命名规则**：`ifa_hmi_variables(mode="import")` 传入 `tableName`（默认 `"默认变量表"`）会按 `.xlsx` 文件名写入对应 HMI 变量表或新建同名变量表。
- **注释规范**：ST 中优先使用 `// 注释` 或 `(* 注释 *)`，支持完整 UTF-8 中文注释与中文路径。
