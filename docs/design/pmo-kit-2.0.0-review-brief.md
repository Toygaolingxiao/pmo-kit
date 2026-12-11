# pmo-kit 2.0.0：现状、架构、功能与审查资料

## 0. 给审查者的说明

- 审查对象：`Toygaolingxiao/pmo-kit`，GitHub `main`，提交 `089b105ca33fe03a017a75fff8c0f976be096851`，产品版本 `2.0.0`。
- 本文整理日期：2026-12-11。文中路径均相对于仓库根目录；实际代码是最终依据。
- 目的：帮助独立审查现状、核实问题、提出可分阶段实施的改进方案。不要把历史蓝图中的愿景当作已实现功能，也不要把测试通过当成产品或安全审计通过。
- 证据标记：**代码**指从源码可见；**测试**指已有自动化用例或记录；**实测**指当前会话实际运行过；**待核实**指基于代码的风险判断，尚未证明所有触发条件。
- 不含 PAT、令牌、浏览器存储内容或客户数据。分享给外部 AI 前，请单独审核将要提供的代码、Excel 和计划文件，不要上传客户或个人敏感信息。
- 仓库 README 声明尚未授予开源许可证。源码及模板的第三方使用应遵守实际许可。

### 希望独立审查回答的问题

1. 产品定位、现有设计与实现有何不一致？优先修什么，哪些应保持不做？
2. 请复核第 10 节的已知问题和风险，给出复现、影响范围、根因和针对性验收测试，不要因为本文写了就直接认定。
3. 以 JSON 为正本、Web 为主工作面、Excel 为交换格式为前提，如何设计可靠的数据迁移、备份、树操作、引用和计划历史？
4. 如何统一计划/预测/实际、任务汇总、健康度、关键路径和周报口径，避免不同展示与导出出现冲突？
5. 本地静态服务、数据导入、HTML/CSV/Excel 输出和浏览器存储应如何建立清晰的信任边界？
6. 请给出按照数据安全、业务正确性、用户体验、性能排序的路线图，每阶段明确改动、兼容性、测试、回滚及不做的内容。
7. 能否在不引入重型框架的前提下改进？如建议重构、服务端或新依赖，须说明收益、成本和迁移条件。

## 1. 产品定位与当前边界

pmo-kit 面向项目负责人、PMO 和咨询顾问，是本地优先项目控制工作台。目标是围绕 WBS、交付物和验收、计划与实际、风险与问题、决策、基线及周报形成管理闭环。源数据以人可读、可比较的 `project-plan.json` 为中心；Web 是日常操作界面；Excel 是受限的交换格式；CLI 输出交付物。

没有账号认证、云同步、实时多人协作、权限服务、项目组合管理、自动排程引擎，也不宣称复刻外部 Excel 模板的宏或公式。课题操作中的“当前操作者”是可输入姓名，不是经过身份认证的用户。

约定：产品 UI、CLI、报错、代码注释使用日语；代码标识符和外部术语可为英文。计划日期通常是 `YYYY-MM-DD`；产品版本与计划自己的基线名称不同。文档可为中文或日语。

依据：`README.md`、`.github/copilot-instructions.md`、`docs/design/pmo-kit-product-blueprint.md`、`docs/01-versioning.md`。

## 2. 技术架构与运行

### 2.1 技术栈

- Node.js 20+，ES Modules。
- 浏览器端：原生 HTML、CSS、JavaScript 和原生 dialog，无 React 或前端构建框架。
- 领域层及 CLI：TypeScript、`tsx` 和 TypeScript 编译器。
- Excel：ExcelJS，浏览器及 CLI 共用转换逻辑。
- 单元/契约测试：Node 内置 test runner 和 `assert`；GitHub Actions 运行测试及类型检查。
- 存储：浏览器 `localStorage`；JSON 导入/导出；CLI 读写本地文件。没有数据库或持久化后端 API。

### 2.2 数据流

```text
examples/development/project-plan.json 或已保存的 localStorage
        ↓
浏览器启动 web/app.js → prepareProjectPlan → state.plan → 渲染各视图
        ↓ 用户操作
校验/业务操作 → 记录变更和内存撤销快照 → repository.save → localStorage
        ↕
JSON 导入导出；ExcelJS → web/js/excel-io.js → XLSX 的可见表与隐藏 PlanJson

JSON → src/render.ts → prepareProjectPlan → HTML/CSV/Mermaid/Markdown/状态摘要
JSON ↔ src/excel.ts ↔ web/js/excel-io.js ↔ XLSX

src/domain/*.ts --tsc--> web/js/domain/*.js（生成目录，不提交）
server.js → 127.0.0.1:4173 静态文件，不负责计划业务或持久化
```

领域校验 `src/domain/project-plan.ts` 与进度计算 `src/domain/project-control.ts` 是 CLI 和浏览器的共用代码。`npm run build:domain` 编译浏览器使用的领域模块；`serve`、`render`、`test` 会先构建。浏览器还有独立的甘特、关键路径、课题状态机、Excel 与周报逻辑，不能将“共享领域层”理解为所有规则均只有一份实现。

`web/js/plan-validator.js` 仍在仓库中，但当前工作台与 CLI 使用共享 `prepareProjectPlan`；本次代码搜索未发现其被引用。是否删除需评估外部引用。

### 2.3 命令

```bash
npm install
npm run serve
npm test
npm run typecheck
npm run render:development
npm run render -- --in path/to/project-plan.json --out path/to/out
npm run excel:export -- --in path/to/project-plan.json --out path/to/plan.xlsx
npm run excel:import -- --in path/to/plan.xlsx --out path/to/project-plan.json
```

`src/excel.ts` 实际按输入扩展名判断导入或导出，两个 npm 命令指向同一入口。`serve` 的地址为 `http://127.0.0.1:4173/web/`。输出目录不要当作计划正本。详见 `package.json`、`tsconfig.domain.json`、`server.js`、`src/excel.ts`。

## 3. 数据模型与校验

### 3.1 根结构

当前计划 `schemaVersion` 为 1，字段与实现以 `src/domain/project-plan.ts` 为准，`schema/project-plan.schema.md` 是说明文档，不是机器执行的 JSON Schema。

| 对象 | 主要字段与约束 |
|---|---|
| `meta` | `projectName`、`planStart`、`planEnd`、`dataDate`；可有 `projectCode`、`pm`、`baseline`、`overallStatus` 等。结束不早于开始；总体状态如有则为 GREEN/AMBER/RED。其他 meta 属性并非全部逐项校验。 |
| `calendar` | `weekendAutoHoliday`、`holidays[]`、`weeklyMeetings[]`、`regularMeetings[]`、`weeklyMeetingRule`。休日日期验证较明确，会议配置并非每个字段都经过同等严格运行时校验。 |
| `org` | `sponsor` 的姓名、头衔、职责；`hats[]` 的 ID、角色、人员、职责。 |
| `milestones[]` | ID、名称、日期、状态、退出条件。 |
| `sprints[]` | ID、名称、开始、结束、目标。 |
| `roles[]` / `raci[]` | 角色 ID、头衔、人员、关注事项；RACI 是字符串映射，非严格的 R/A/C/I 枚举。 |
| `wbs[]` | 见下节，编号、层级、状态、计划/预测/实际、负责人、成果物、依赖等。 |
| `raid[]` | ID、类型、标题、影响、概率、负责人、应对、状态，可带期限与 WBS 引用。类型允许 risk/assumption/issue/dependency/decision，不区分大小写。 |
| `decisions[]` | ID、议题、选项、建议、决策者、期限、决定日期、状态、WBS、备注。文档提到 open/decided，但运行时只要求状态为非空字符串。 |
| `baselines[]` | ID、冻结时间、作者、任务快照；快照包含任务 ID、计划开始/结束和可选工数。当前校验没有完整确保快照日期顺序和当前 WBS 引用。 |
| `tickets[]` | 课题及负责人、状态、期日、WBS、延期申请、评论、提及、回应和历史，见第 5 节。 |
| `masters` | 人员姓名/所属；自定义状态 ID、显示名、颜色、语义类别。颜色目前未做完整格式校验。 |
| `changeLog[]` | 版本、日期、作者、说明。 |

### 3.2 WBS

字段包括 `id`、`name`、可选 `nameJa`、`level`、`type`、`status`、`owner`、`sprint`、`start/end`、`forecastEnd`、`actualStart/actualEnd/actualEffort`、`effortDays`、`pct`、`deliverable`、`acceptance`、`evidence`、`checklistRef`、`dependsOn[]`、`relations[]`。关系元素包括 `predecessorId`、`type`（FS/SS/FF/SF）及整数 `lagDays`。

规则包括：ID 唯一；层级为 1–4 整数并等于点分编号深度；父编号存在；真实日期、结束不早于开始；进度 0–100；计划工数非负；完成状态和 100% 一致、未着手为 0%；引用的前置任务存在，禁止自依赖与循环。角色/组织/主数据人员集合非空时检查 owner，周期集合非空时检查非空 sprint。WBS 可以使用主数据中定义的自定义状态；`type` 本身并非严格枚举。实绩日期成对出现时检查先后。

注意：文档“可空”与某些组合校验并不完全等价：人员集合非空时空 owner 也会被名单检查；未提供有效字符串的 sprint 可能默认 `SP-1`。`relations` 非数组时被忽略；直接传入非 JSON 的 `Infinity` 等特殊数值还需检查可选数值的有限性。必填非空字符串并不等于先 trim 再判空。

### 3.3 课题

`tickets[]` 包含 `id/title/reporter/assignee/status/dueDate/wbsId/ballUnknown/needsImprovement/dueChangeRequest/comments/lastUpdatedAt/history`。状态为 `todo/in_progress/resolved/closed/cancelled`。延期申请包含申请期日、理由、申请人、时间及 pending/approved/rejected；评论包含作者、内容、提及与回应；历史包含动作、操作者和前后值。某些 `at/requestedAt` 只检查非空字符串，不保证时间戳格式。非空 WBS 引用必须存在。

领域验证、UI 状态机和角色操作是不同层次：合法的 JSON 不代表曾经过审批、合法状态转换或拥有可信身份。接受条件和完成证据的检查也主要存在于部分 UI 操作，不是所有入口统一的领域不变量。

### 3.4 模型与存储风险

父子顺序对 UI 汇总有意义，但共享验证主要验证 ID 和父 ID；WBS 操作另用 `assertWbsOrder` 检查连续子树。其他导入入口是否一致执行顺序校验值得复核。实体的唯一 ID、WBS 引用、依赖循环在共享验证中部分有覆盖；不应推断所有跨实体规则、日期先后、状态枚举及未知字段均已严格验证。

## 4. 主要 Web 功能

页面有项目概要、WBS、课题、风险/课题/决策、主数据五个主要视图。顶部可输入操作者姓名、导出 JSON、加载开发样例；启动后进入 WBS。业务画面及提示主要使用日语。

### 4.1 项目概要

展示项目名称、PM、计划期间、基线、基准日、手工总体状态及计算状态；有计划/实际进度、任务状态构成、里程碑、需关注工作和待判断事项。待判断内容包括课题队列、风险及未决决策；入口可切换视图，不等同于保证直接定位对应记录。

### 4.2 WBS 与甘特

- 按状态筛选、按名称/负责人搜索，展开和折叠树，显示总数、显示数与关键任务数。
- 行中有编号、名称、状态、负责人、计划及实际时间条、状态日线、依赖提示、删除入口；可调整列宽。叶子任务参与稲妻线（进度折线）；关键路径任务有突出样式。
- 时间范围可选项目全期、30/60/90/180 天或指定起止，可前后移动、以基准日居中。日/周/月只改变分组和展示密度，不修改计划；周一为周起点，区间边缘裁切。
- 单击名称打开详情，双击名称行内编辑；状态和负责人可快速编辑；有右键菜单、新增、复制、删除、上下移动、撤销/重做。
- 详情可输入编号、层级、名称、类型、状态、负责人、周期、日期、进度、工数、成果物、验收、证据及依赖。WBS 最高四层。
- 子任务插入父子树末尾；复制只支持单个叶子任务；上下移动只支持单个同级任务且带子树。删除后若残留子任务或引用则拒绝。缩进、反缩进禁用，不能安全改层级。
- 右键“下方插入”的行为需复核：代码生成顶层 ID 并按常规插入，不能保证紧接所点行。
- 父任务显示范围取后代最早和最晚日期，父显示进度为后代简单平均；项目整体进度采用叶子任务工时加权，二者不能混为同一指标。
- 完成证据检查不是所有路径都一致：详情与快捷状态有检查，右键固定进度到 100% 的分支未见同一检查。建议增加端到端和不变量测试。

来源：`web/index.html`、`web/app.js`、`web/js/components/wbs-table.js`、`web/js/wbs-operations.js`、`web/js/gantt-calc.js`、`web/js/timeline-scale.js`。

### 4.3 日历与会议

- 可设置周末休日、列出日本节假日候选、删除休日并保存；取消丢弃草稿。页面存在手动添加公司休日控件，但本次代码盘点未发现对应点击绑定，应实测确认。
- 定例会议表单可配置名称、时间、重复选项、间隔、星期、起止、地点、参加者和说明。界面编辑第一条，保存时会替换会议数组。
- **不要把重复日程当成完整 RFC/Outlook 日历引擎**：代码中有按 7/14/28 天步进的简化逻辑，未完整应用界面提供的所有日/周/月/年、间隔和星期配置。Outlook 入口只是打开撰写，未传递完整重复规则，也没有自动发送或双向同步。

来源：`web/js/holidays.js`、`web/js/components/dialogs.js`、`web/app.js`。

### 4.4 课题管理

可起票、填写标题、负责人、期限和 WBS；负责人不明时由起票者暂代。界面按照当前输入的操作者及状态展示受领、移交、退回、解决、关闭、打回、取消等动作。包括待受领、需更新、未回应提及、延期待批准、负责人不明、PMO 改善等队列；评论支持提及、回应和操作历史。

规则示例：当前负责人受领或解决；起票者关闭或打回已解决课题；非起票者通过申请和批准调整延期。所有权限仅是本地名字条件，不可作为安全授权。

### 4.5 RAID、决策、变更与主数据

- RAID 可以新增 Risk/Issue/Assumption/Dependency，记录标题、影响、概率、负责人、期限、WBS 与应对，展示暴露度和逾期；现有卡片未看到完整编辑、删除、关闭操作。
- 可新增决策议题、选项、建议、决策者、期限、关联 WBS 和备注；未决项可标为已决；未发现完整编辑、删除和撤销已决功能。
- 变更历史可手工追加；常见操作会追加说明，但不能将其等同于完整不可篡改审计日志。
- 人员及状态主数据支持新增、删除和编辑；内置状态不可删除、类别不可修改。保存验证人员非空及姓名不重复。草稿需点击保存。

来源：`web/js/components/tickets.js`、`web/js/ticket-fsm.js`、`web/js/components/history.js`、`web/js/components/master-board.js`、`web/js/masters.js`。

### 4.6 周报、基线、历史、导入导出

- 周报预览/下载 Markdown，包含健康度、延迟、基线偏差、逾期 RAID、未决决策、课题队列和未来里程碑。
- 冻结基线保存 WBS ID、起止和工数快照，不锁定后续计划；周报可与最近基线比较。
- 撤销/重做使用页面内存最多 40 个计划快照，刷新后不保留；新操作清除 redo。快捷键未排除输入框，可能干扰文本自身撤销。
- JSON 导入完成解析、迁移及校验后替换当前计划；导出完整计划。加载开发样例和半年演示会先要求确认替换。
- Excel 仅支持当前 pmo-kit 自己导出的特定格式，具体见第 7 节。

### 4.7 无障碍及适配

页面有原生按钮、对话框、部分标签、`role=alert/status`、Escape 菜单关闭和减少动画样式。WBS 使用 `div/span` 而非完整语义表格，选择、右键菜单、部分状态/负责人入口和列宽操作主要依赖鼠标；不能宣称完整键盘和读屏支持。窄屏仍需横向滚动，不能认为已完成所有内容的单列重排。

## 5. 算法口径

### 5.1 日期与进度

共享计算以天为单位，工作日统计包含两端；默认周末为休日，项目日历显式休日也排除。计划进度依据截至基准日已经过的工作日与总工作日计算；没有工作日时返回 0。

叶子任务按点分 ID 判断，不固定要求 level 3。工时加权使用正 `effortDays`，否则权重为 1；无统计对象为 null。单任务偏差为实际进度减计划进度；`progressVariance` 的方向阈值与 `taskHealth` 的 ±10 个百分点判断并不相同，不可笼统称“所有方向阈值一致”。

项目健康度排除 deferred 叶子；无对象为 UNKNOWN。存在延迟且偏差 ≤−20 点时 RED，其他延迟 AMBER，否则 GREEN，并提供理由。手工 overallStatus 与计算状态可能冲突，状态摘要包含冲突标记。应审查不同界面、CLI、周报是否真正采用一致输入及阈值。

### 5.2 关键路径、基线、产出边界

浏览器关键路径代码按依赖和日历日计算，支持 FS/SS/FF/SF 及 lag，零余量任务标为关键；它不是自动排程引擎。CLI Mermaid 主要使用 `dependsOn` 生成 `after`，不能认为完整输出 `relations` 类型和 lag；HTML 甘特的依赖保真需独立核查。

基线是快照而不是自动审批或锁定机制。周报是生成的管理摘要，不等同于不可编辑的审计证据。实现位置：`src/domain/project-control.ts`、`web/js/schedule.js`、`web/js/gantt-calc.js`、`web/js/weekly.js`、`src/render.ts`。

## 6. 存储、迁移与恢复

- 当前浏览器计划键为 `pmo-kit-wbs-project-v4`；操作者另外存储。无已存计划时加载开发示例。无云同步，换浏览器或清除站点数据可能丢失本地状态，应主动导出 JSON 备份。
- `prepareProjectPlan` 先克隆输入、迁移、校验；缺 schemaVersion 视为旧版本，迁至 1 时补缺省集合与日历；更高版本拒绝。浏览器启动时如保存数据需要迁移，要求下载迁移前副本；JSON/Excel 导入迁移亦触发备份下载。下载行为并不证明文件已安全保存。CLI 在内存迁移，不自动备份。
- localStorage 中无效 JSON 会抛出错误，启动显示致命错误；当前代码不再按固定日期或项目代码删除计划，但未看到旧键自动迁移及损坏数据隔离/恢复界面。导入校验失败不应替换当前计划。
- 内存快照历史与计划中的 `changeLog` 不是同一机制；前者不跨刷新，后者不是防篡改日志。

来源：`web/repository.js`、`web/app.js`、`src/domain/project-plan.ts`。

## 7. Excel 与 CLI 输出

### 7.1 原生 Excel 格式

ExcelJS 导出可见表 `WBS`、`RAID`、`Decisions`、`Baselines`；整个计划以分块 JSON 存在 `veryHidden` 的 `PlanJson`。因此里程碑、角色、课题、日历等可以随完整 JSON 往返保留，但**没有独立可见工作表供全部字段编辑**。

导入先要求 `PlanJson`，再把存在的四个可见表的编辑覆盖回计划。可见表缺失或列缺失会保留对应隐藏数据，可见行删除会反映；调用方随后做共享验证。每张存在的可见表需要隐藏 `__pmo_row` 行标识；重复、不合法、超范围标识及原 ID 对应行缺失标识会拒绝。移动/排序时必须带整行；复制行时新行需清空识别值。空基线没有可见行，无法仅靠删行删除。

边界：如果同时清除原行标识并修改 ID，它可能被视为新行，系统无法判断它原本是谁。不要声称保护能识别所有误操作。旧版或外部 Excel 不支持；需要用原始 JSON 经 2.0.0 重新导出，再手工迁移旧文件中的编辑。CLI 和 Web 共用此限制。

导出对可能被表格解释成公式的字符串做前缀处理；导入对**识别的数据列**的公式单元格报错，并不意味着扫描整个工作簿的所有单元格或宏。本次代码盘点未看到 Excel 文件大小/行数上限，需审查内存与拒绝服务风险。来源：`web/js/excel-io.js`、`src/excel.ts`。

### 7.2 CLI 成果

JSON 经 `prepareProjectPlan` 后生成：

- `plan.html`：可在浏览器打开或打印 PDF。
- `wbs.csv`、`schedule.csv`、`milestones.csv`。
- `gantt.mmd`：Mermaid 甘特。
- `reports/weekly-status-latest.md`。
- `status-summary.json`：进度、健康、理由及状态冲突等。

CSV 对危险前缀做公式防护；Markdown 表格管道符和 Mermaid 特殊符号有处理；HTML 有转义工具，但**代码盘点发现部分 ID、RAID 字段及角色表头可能直接插入 HTML，需用完整可通过校验的对抗样本复测**。现有测试仅覆盖部分字符串，不能推出全字段安全。`src/render.ts`、`tests/render.test.ts`。

## 8. 示例、文件地图与文档

### 8.1 示例

- `examples/development/project-plan.json`：开发样例，任务状态是画面测试数据，不代表项目发布进度。
- `examples/showcase/project-plan.json`：虚构“社内営業・受注業務基盤の刷新”，2026-09-01 至 2027-02-26，状态日 2026-12-11；6 个阶段、12 个工作流、36 个末端任务，共 54 行。包含前后错开的日期、计划/预测/实际、成果物、验收、依赖、RAID、课题、决策和基线。显示初始范围为基准日前后约 90 天；替换当前计划前确认，可撤销。
- `inputs/reference/WBS_Templete1.xlsx`：历史参考模板，不代表当前 Excel 导入兼容。`inputs/private/` 被 Git 忽略，用于私有输入，不能仅凭忽略规则保证服务器安全。

### 8.2 文件职责

| 路径 | 职责 |
|---|---|
| `web/index.html`, `web/styles.css` | 页面骨架、样式、原生表单及视图。 |
| `web/app.js` | 状态、渲染、事件、导入导出、页面启动，集中度高。 |
| `web/repository.js` | localStorage 读取、写入及样例加载。 |
| `web/js/components/*` | WBS 表、对话框、历史、课题、主数据组件。 |
| `web/js/wbs-operations.js` | 子树顺序、同级编号、插入、复制和移动。 |
| `web/js/gantt-calc.js`, `timeline-scale.js` | 进度线和时间尺度。 |
| `web/js/schedule.js`, `weekly.js` | 关键路径、基线和业务周报。 |
| `web/js/ticket-fsm.js`, `masters.js` | 状态机、操作角色条件、主数据规则。 |
| `web/js/excel-io.js` | 浏览器与 CLI 共用 Excel 转换。 |
| `web/js/holidays.js`, `utils.js`, `plan-check.js` | 休日、基础工具、导入前日期检查。 |
| `src/domain/project-plan.ts` | 类型、迁移、运行时验证、跨引用检查。 |
| `src/domain/project-control.ts` | 工作日、计划/实际进度、汇总、健康度。 |
| `src/render.ts`, `src/excel.ts` | CLI 成果生成与 Excel 转换入口。 |
| `server.js` | 仅回环地址的本地静态服务；不提供业务 API。 |
| `tests/`, `src/domain/*.test.ts`, `web/js/*.test.js` | 领域、生成器、样例、状态机、Excel 和 WBS 操作用例。 |
| `README.md`, `schema/`, `docs/`, `wbs.md` | 当前用法、模型说明、历史方案和待办；历史方案不一定是现状。 |
| `VERSION`, `package.json`, `package-lock.json` | 产品版本与依赖；计划数据自身的 `schemaVersion` 独立。 |

## 9. 验证记录与覆盖缺口

**实测（提交 089b105 前后）：**

- `npm test`：73 项通过，浏览器相关 JS 42 项、TypeScript 31 项。
- `npm run typecheck`：通过；范围由 package 脚本指定，不等于对全部 JS 静态类型检查。
- GitHub `main` 的 [CI 运行](https://github.com/Toygaolingxiao/pmo-kit/actions/runs/48733251303) 通过；包含安装、测试、类型检查。GitHub 提示 checkout/setup-node 动作的 Node 20 运行时弃用警告。
- 隔离浏览器曾验证半年演示、36 个进度线点及日/周/月切换；复制叶子、移动子树、阻止删除存在引用任务；原生 Excel 成功导入，缺格式/行标识的导入拒绝并保持原计划。不是所有浏览器、尺寸或交互路径的全量 E2E。
- 浏览器版本显示 `2.0.0`；推送到远端 `main` 的提交确认与本报告一致。

**现有自动化测试：**

- 计划迁移、错误日期、ID 与引用、循环、状态与层级。
- 叶子、工作日、工时加权、逾期、空集合健康度。
- CSV 公式前缀、部分 HTML 转义、Mermaid 和 Markdown。
- 课题状态机和角色动作；WBS 子树移动/复制、时间刻度和进度线；Excel 多种往返/格式拒绝；半年样例契约。

**明显缺口：** 没有覆盖全部服务器路径与符号链接、所有 HTML 字段注入、完整 UI 键盘与屏幕阅读器、各浏览器/移动设备、文件大小与性能压力、完整导入前后跨实体语义、日历周期与 Outlook 真正往返、所有故障与恢复。73 项测试不是覆盖率指标，也不是独立安全审计。

## 10. 已知问题、退化和风险

### P0：应优先复核并处理

1. **静态服务器路径禁区绕过，已复现状态码。** `server.js` 在路径规范化前做拒绝前缀判断。针对本机服务，仅检查响应码、未读取文件内容：`/.git/config` 返回 403，而 `/web/%2e%2e/.git/config` 返回 200。Issue #2 最新评论也报告 `inputs/private` 的相同绕过。服务器虽绑定 `127.0.0.1`，但不能把它视为可靠的私有文件隔离。还需审查规范化后路径、realpath、仓库内指向私有目录的链接、平台差异及静态白名单。**不要把敏感文件交给外部 AI或访问本机接口。**
2. **CLI 生成 HTML 部分字段可能未统一转义，待完整复现。** 对部分 WBS/里程碑 ID、RAID 字段与角色表头的代码检查发现直接插值；字段验证只要求字符串时可能成为 HTML 注入入口。现有测试中的 name 转义不足以覆盖全部字段，须用通过验证的样本证明影响。
3. **存储恢复退化。** 固定日期删除已移除，但旧键迁移、损坏数据隔离恢复并未在当前 repository 中出现；启动失败显示错误页而非完整恢复流程。避免为“恢复”而自动覆盖原始数据。

### P1：正确性和完整性

4. 完成证据检查在右键进度与其他编辑路径不一致，导入验证也不是同一业务操作检查。
5. 会议重复模型/日历显示与表单语义不完全一致；单条编辑可能替换多个会议，Outlook 仅打开撰写。
6. RAID 编辑/关闭、决策编辑/撤销等不完整；WBS 缩进/反缩进禁用，父复制/批量移动受限；“下方插入”位置需核实。
7. Excel 行标识与 ID 同时改动无法识别；无可靠标识的旧/外部 Excel 暂不支持；没有看到大小/行数上限；需要使用前备份 JSON。
8. 叶子加权、父任务简单平均、单任务方向与总体健康度阈值不完全相同；关键路径以日历日为基础，CLI Mermaid 不完整表达 `relations` 和 lag。需界定有意口径与缺陷。
9. 领域校验对会议子字段、决策状态、基线任务日期/引用、RACI 值、可选数字等存在强弱不一；UI 操作约束并不自动适用于 JSON/Excel。
10. 树依赖连续数组顺序，但共享校验与 UI 操作层检查不完全相同；所有入站和写入入口都应独立验证。

### P2：工程与体验

11. `web/app.js` 体量大，多个视图、计算和持久化操作耦合；历史 `web/js/plan-validator.js` 未发现引用，清理前需验证。
12. localStorage 配额、无并发冲突处理、浏览器清理和跨设备无同步；撤销快照只在内存；无自动备份。
13. 可访问性和手机体验不完整，WBS 的键盘/语义表格/拖动需要专项审查；长时间轴性能未量化。
14. 用户可输入操作者名，所有角色动作仅是本地 UI 规则，不是身份验证或授权。
15. 静态服务除禁区外仍可提供仓库内如 `package.json` 的文件；未实现最小资源白名单。
16. 安全响应头仅有基础措施；对不可信输入的全路径防护、文件大小、跨站请求及威胁模型尚未完成独立审计。

## 11. GitHub issue 与版本状态

当前开放 [Issue #2](https://github.com/Toygaolingxiao/pmo-kit/issues/2)，原始问题针对 v1.1.1。后续评论曾确认 P0、P1 各批修复，但审核者随后重新打开 P0-4 编码路径绕过；剩余清单还包含静态白名单及 Web/CLI 校验重复维护。现在共享验证已接入主要路径，但遗留文件、持久化恢复和重新发现的问题仍需逐项核实，因此 issue 不应仅因发布或 CI 通过而关闭。

GitHub `main` 已推送 `2.0.0` 提交 `089b105`；`integration/pmo-reconciliation` 指向同一提交。未创建 GitHub Release 或版本标签。历史备份分支与 stash 存在于工作环境；本地 `.vscode/tasks.json` 未提交，不属于远端产品发布内容。

## 12. 建议审查交付格式

请按严重程度与置信度给出表格：编号、问题、可复现步骤、影响、根因、代码位置、建议、测试和兼容性。区分“已验证事实”“从代码推断”“设计选择”和“新增需求”。明确指出本文错误、遗漏或过时描述。

然后给出分阶段路线，每阶段写清：范围、非目标、依赖、是否改变现有数据格式、迁移及回滚、自动化与浏览器验收、完成标准。不要把禁用功能描述为已完成，也不要建议上传实际客户计划、浏览器 localStorage 或凭据作为审查材料。
