# Web 工作台的早期决定

WBS 的日常编辑放在浏览器里。JSON 是正本。Excel 用来交换。HTML、CSV、Mermaid、Markdown 用来交给客户。

2.0.0 仅支持 pmo-kit 自己导出的 Excel 往返，不兼容旧格式或其他 Excel。WBS 的缩进与反缩进暂不可用；具体操作和限制见 [README](../../README.md)。

工作台现在已经能改计划，不再是只读原型。本地打开：

```bash
npm install
npm run serve
```

浏览器访问 `http://localhost:4173/web/`。`npm run serve` 会先编译 `src/domain`，页面才能做校验。

信息架构和后面的改造顺序，见 [pmo-kit-rebuild-proposal.md](pmo-kit-rebuild-proposal.md)。
