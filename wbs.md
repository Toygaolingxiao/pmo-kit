# 工作顺序

设计正文不写在这里。读 [docs/README.md](docs/README.md)。

当前状态以 [README](README.md) 和 [变更记录](docs/10-changelog.md) 为准。历史重构方案中的阶段版本号不是已发布版本。

已实现：计划迁移与共享校验、进度及健康度计算、WBS 安全操作、半年演示和原生 Excel 往返。

仍待处理：

1. WBS 树与操作命令的进一步统一；安全支持编号及关联引用的同步改写后，再开放缩进与反缩进。
2. 表格渲染性能和空白项目体验。
3. 旧格式与其他 Excel 导入暂缓；若将来恢复，需先明确安全映射与验收规则。

原始 Excel 模板在 [inputs/reference/WBS_Templete1.xlsx](inputs/reference/WBS_Templete1.xlsx)。样例计划在 `examples/development/project-plan.json`。
