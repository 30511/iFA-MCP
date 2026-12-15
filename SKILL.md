# iFA-MCP V2.0 实战操作手册与能力边界（SKILL.md）

本手册面向接入 `iFA-MCP` 的 AI 编程助手与工控工程师，总结了 **汇川 iFA Evolution V1.5.3.5** 的底层自动化能力、推荐开发模式以及清晰的工程边界。

---

## 一、从零构建模块化工业工程的标准流水线

借助 V2.0 的 36 个工具，AI 可以仅凭需求提示词完成从空白工程到可编译 PLC + HMI 工程的搭建：

```
1. 工程与设备初始化
   ifa_launch(空白 .fasln)
     ──► ifa_add_device(category="PLC", model="EVO523-0808TN(TP)")
     ──► ifa_add_device(category="HMI", model="IT9070E")

2. 分层批量构建 PLC（推荐按“底层数据类型 → 全局变量 → 面向对象基础库 → 工艺站 → 主程序+任务”分批用 ifa_write_bundle 导入）
   ifa_write_bundle({
     duts:       [E_Mode, ST_AxisItf, ST_Station, ...],
     gvls:       [GVL_Config, GVL_App, ...],
     pous:       [FB_Cylinder, FB_Station, PRG_Main, ...],
     actions:    [{ parentPou: "FB_Station", name: "act_Auto", ... }],
     methods:    [{ parentPou: "FB_Station", name: "m_Reset", ... }],
     properties: [{ parentPou: "FB_Station", name: "p_Step", ... }],
     tasks:      [{ name: "MainTask", interval: 4, pouInstances: ["PRG_Main"] }]
   })

3. 原生编译 + 自动纠错自愈
   ifa_compile(rebuild=true)
     ├── errorCount > 0 ──► 读取 messages 精确行号与报错描述 ──► 覆盖修正 ──► 重新编译
     └── errorCount == 0 ──► 进入 HMI 或本地仿真验证

4. HMI 协同配置
   ifa_hmi_sync_plc_vars()
   ifa_hmi_variables(mode="import", tableName="默认变量表", variables=[...])
   ifa_hmi_add_screen() / ifa_hmi_add_script()
   ifa_hmi_compile()

5. 持久化保存
   ifa_save()
```

---

## 二、真实能力边界（什么能 100% 自动化 vs 什么仍需工程师界面确认）

| 工程环节 | V2.0 自动化能力 | 技术机制 | 说明与边界 |
|---|---|---|---|
| **添加 PLC / HMI / PC 设备** | ✅ 全自动 | UIA `添加新设备` + 型号树自动展开 | 实测 `EVO523-0808TN(TP)` 与 `IT9070E` 一次添加成功 |
| **PLC 全部代码与面向对象结构** | ✅ 全自动无损 | PLCopenXML v2.01 双向引擎 | 完整支持 PRG/FB/FUN/Action/Method/Property/GVL/STRUCT/ENUM/多级中文文件夹 |
| **任务配置与 PRG 周期挂载** | ✅ 全自动 | PLCopenXML `task` + `taskSettings` | 支持新建/修改 `MainTask` 等任务的周期、优先级、看门狗与 `pouInstance` |
| **PLC 编译 / 预检查 / 自动修错** | ✅ 全自动 | WPF UIA + 巡视区 Grid 抓取 | 精准捕获编译错误行号、警告与输出日志 |
| **读取现有硬件拓扑 / 伺服轴 / IO 映射** | ✅ 全自动 | Full XML 解析 + `导出IO映射` | AI 可完整读懂现有硬件模块、EtherCAT 轴及 IO 表 |
| **HMI 设备树 / 画面与脚本节点创建** | ✅ 全自动 | WPF UIA `ExpandCollapsePattern` + 右键菜单 | 支持新增画面/画面组/脚本/脚本组 |
| **HMI 变量表双向批量读写 & 同步 PLC 变量** | ✅ 全自动 | 官方 24 列 `.xlsx` ExImport + UIA | `同步PLC变量`、批量 `.xlsx` 导入（支持指定表名）、多表导出解析为 JSON |
| **HMI 编译与报错抓取** | ✅ 全自动 | WPF UIA + 编译面板 | 支持增量编译与重新编译 |
| **本地仿真 / PC 运行系统启停** | ✅ 安全可控 | 工具栏 UIA | 仅开放本地仿真，不开放真机下载 |
| **EtherCAT 物理从站扫描 / 硬件接线与轴参数标定** | ⚠️ 需人工确认 | 依赖物理总线与私有硬件 `.inodevice` | 建议工程师在界面搭好硬件总线与伺服轴后，由 AI 用 `ifa_list_hardware` 读出并编写全部控制逻辑 |
| **HMI 画面内图形控件拖拽布局 & 脚本正文编辑** | ⚠️ 需人工绘制 | HMI `.ino` 画面文件为专有加密二进制格式，iFA 未提供画布 XML 导入接口 | AI 可建好全部 HMI 变量表、画面/脚本骨架并输出控件绑定清单与 JS/脚本源码，界面排版由工程师快速完成 |
| **物理真机 PLC 下载与伺服使能** | 🔒 安全禁止 | `IRON-RULES.md` 强制红线 | 必须由现场工程师核对安全后手动操作 |

---

## 三、常见避坑与性能贴士

1. **大模块优先用 `ifa_write_bundle`**：一次导入 10 个块比调用 10 次单块工具快 8 倍以上，且避免跨对象引用先导报错。
2. **孤立 FB 编译器优化**：若某 FB 尚未被任何 GVL/PRG 实例化，增量编译可能会跳过该 FB 检查；建议配合 `rebuild: true` 或先在 GVL/PRG 中声明实例。
3. **HMI 变量表名**：`ifa_hmi_variables(mode="import")` 若传 `tableName: "Station1"` 会在 HMI 下新建名为 `Station1` 的变量表；传 `"默认变量表"`（默认）则直接写入默认变量表。
4. **不要跨类型重名**：同一 PLC 下 `DUT` / `GVL` / `POU` 不能重名。
