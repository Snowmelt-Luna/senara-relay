## ✨ 本次更新（v5.0.0 → v5.1.0）

### 🛠️ 工具调用解析（核心修复）

上游模型手写 `[[TOOL_CALL]]` 时偶发 JSON 不规范导致工具调用整段泄漏为文本。本版本新增零依赖宽松 JSON 修复器 `src/json-lenient.mjs`，与解析器协同处理：

- `873d7fb` 兼容 `</previous_tool_call>`、`[/TOOL_CALL]` 等错误结束标记，丢弃游离标记
- `52f48db` 宽松解析字面换行、未转义引号、尾随逗号、单引号、裸键、注释；多行代码逐字节保真（`\n`、`\0`、`\"` 不改坏）
- `6affba3` 模型漏写外层 `}` 时自动补齐（仅结束标记前或流结束启用，字符串未闭合仍降级文本）
- `4ffce33` 修复对象提前闭合、字段落在数组层级的错位写法（如 `}]},"multiSelect":false}`）
- `aa474c5` 异常时落盘原始文本与分片至 `data/toolcall-leaks.log`；提示词强化「参数必须是合法 JSON」

### 🔁 空回复自动重试

- `54b378d` 上游返回 0 正文但有 usage 时自动重试最多 2 次（60s 预算），流式/非流式均生效；仍为空则显示「（上游本次未返回内容，请重试）」并记录上游事件诊断

### 🎨 外观与开源

- `c89e0fa` 象牙白 + 黄铜印章新图标（`favicon.svg` / `icon-192.png` / `icon-512.png`）与 MIT LICENSE
- `bb6dafe` README 改为落地页并新增在线「快速体验」；拆分为 `docs/` 下 9 份细分文档

### 📦 三端源码包

- `senara-relay-v5.1.0-{linux,windows,macos}.zip` + `SHA256SUMS.txt`
- 零第三方依赖，Node.js ≥ 22.5，解压后 `node --disable-warning=ExperimentalWarning server.mjs`

**Full Changelog**: https://github.com/Snowmelt-Luna/senara-relay/compare/v5.0.0...v5.1.0
