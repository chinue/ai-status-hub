# AI Status Hub 设计文档索引

## Gemini CLI 用量检测（0.6.102）

| 文件 | 设计文档 |
|---|---|
| `src/providers/gemini/index.ts`、`auth.ts`、`api.ts`、`agyCli.ts`、`http.ts`、`pricing.ts`、`ui.ts`、`src/providers/registry.ts` | `v2-provider-abstraction.md#gemini-provider` |
| `src/providers/gemini/localParser.ts`、`src/calc.ts` | `v2-local-estimation-design.md#gemini-local-parser` |
| `src/config.ts`、`src/presenters/statusBar.ts`、`src/presenters/dashboard.ts` | `v2-phase2-implementation.md` |
| `src/i18n.ts` | `CODING_STANDARDS.md#gemini-双语提示` |
| `test/gemini.test.ts` | `v2-test-design.md#gemini-cli-用量检测06102` |

## Codex 混合日志（0.6.101）

| 文件 | 设计文档 |
|---|---|
| src/calc.ts、src/services/localUsageService.ts | v2-local-estimation-design.md |
| src/config.ts、src/services/scheduler.ts、src/store.ts、src/types.ts | v2-phase2-implementation.md |
| src/providers/codex/localParser.ts、src/providers/codex/pricing.ts | v2-provider-abstraction.md |
| test/calc.test.ts、test/codexUsage.test.ts、test/modelPricing.test.ts | v2-test-design.md |

## Codex 第三方模型统计隔离（0.6.100）

| 文件 | 设计文档 |
|---|---|
| `src/calc.ts`、`src/services/localUsageService.ts` | [第三方模型口径成本聚合](v2-local-estimation-design.md#codex-第三方模型统计隔离06100) |
| `src/services/scheduler.ts` | [官方模型成本校准](v2-phase2-implementation.md#codex-官方模型成本校准06100) |
| `src/providers/codex/localParser.ts` | [空 rate_limits 快照过滤](v2-provider-abstraction.md#codex-空-rate_limits-快照过滤06100) |
| `test/codexUsage.test.ts` | [回归覆盖](v2-test-design.md#codex-第三方模型统计隔离06100) |

## AutoDL

| 文件 | 设计文档 |
|---|---|
| `src/providers/autodl/index.ts`、`src/providers/registry.ts`、`src/providers/deepseek/pricing.ts` | [Provider 与五折费率](v2-provider-abstraction.md#autodl-provider) |
| `src/providers/claude/localParser.ts`、`src/services/localUsageService.ts`、`src/calc.ts` | [日志归属与聚合](v2-local-estimation-design.md#autodl-本地统计) |
| `src/config.ts`、`src/services/scheduler.ts`、`src/presenters/statusBar.ts` | [配置、刷新和状态栏](v2-phase2-implementation.md#autodl) |
| `src/presenters/dashboard.ts` | [仪表盘](v2-dashboard-design.md#autodl) |
| `src/i18n.ts`、`test/autodl.test.ts` | [双语提示](CODING_STANDARDS.md#autodl-双语提示)、[回归覆盖](v2-test-design.md#autodl) |

AutoDL 官网账单涉及 `src/providers/autodl/auth.ts`、`src/providers/autodl/webApi.ts`、`src/providers/autodl/index.ts`、`src/calc.ts` 和 `src/types.ts`，见 [AutoDL 官网账单](v2-provider-abstraction.md#autodl-website)。`src/extension.ts` 和 `src/presenters/statusBar.ts` 见 [Phase 2](v2-phase2-implementation.md#autodl)，`src/presenters/dashboard.ts` 见 [仪表盘](v2-dashboard-design.md#autodl)，`test/autodlWeb.test.ts` 见 [账单回归](v2-test-design.md#autodl-website)。

## 提交前边界修正（0.6.61）

localUsageService.ts 对应 v2-local-estimation-design.md#0661提交前边界修正2026-11-30；三个 localParser.ts 同步该文档及 v2-provider-abstraction.md#0661临时文件状态错误。目录/额度回归对应 v2-test-design.md#0661提交前边界回归。

## 仪表盘 CPU 验证（2026-11-30）

docs/cpu-dashboard-benchmark-2026-11-30.csv 为 0.6.60 的仪表盘关闭、各供应商单窗口、三窗口及 Codex 延长采样汇总；条件和图表加载核验位于 v2-local-estimation-design.md#仪表盘-cpu-对照2026-11-30。

## 真实 CPU 验证（2026-11-30）

docs/cpu-benchmark-2026-11-30.csv 为真实 VS Code 1.148.0 的无插件/0.6.57/0.6.60、单/三窗口及启动/稳定阶段 CPU 汇总；测试条件、口径与结果说明位于 v2-local-estimation-design.md#真实-vs-code-cpu-对照2026-11-30。

## 目录索引补齐与共享快照 v2（0.6.60）

src/services/localUsageService.ts 对应 v2-local-estimation-design.md#0660codexcline-目录索引与共享快照免重写2026-11-30；src/services/cacheService.ts 对应 v2-phase2-implementation.md#0660共享本地快照-v2-与心跳2026-11-30；src/providers/codex/localParser.ts 对应 v2-provider-abstraction.md#0660codex-目录发现共用索引。新增 test/sharedSnapshotPerformance.test.ts 及目录/续期回归对应 v2-test-design.md#shared-local-snapshots。

## Kimi 目录发现优化（0.6.59）

src/services/localUsageService.ts、src/providers/kimi/localParser.ts、src/providers/claude/localParser.ts 对应 v2-local-estimation-design.md#0659目录发现缓存2026-11-30；src/extension.ts 对应 v2-phase2-implementation.md#0659目录发现资源生命周期2026-11-30；src/providers/base/types.ts 对应 v2-provider-abstraction.md#0659本地解析器发现与释放协议；test/localFileIndex.test.ts 对应 v2-test-design.md#local-file-discovery。

## 后台 CPU 优化（0.6.58）

localUsageService.ts、Claude/Kimi localParser.ts 对应 v2-local-estimation-design.md#0658后台采集-cpu-优化2026-11-30；Codex localParser.ts 对应 v2-provider-abstraction.md#0658codex-local-parser-缓存与追加读取；extension.ts、config.ts、scheduler.ts、cacheService.ts 对应 v2-phase2-implementation.md#0658多窗口本地采集协调2026-11-30。新增 localUsagePerformance.test.ts 及既有流式/调度回归对应 v2-test-design.md#local-usage-performance。

> **用途**：代码变更后，通过 `grep -r "DESIGN:" src/` 快速定位相关设计文档。
>
> **维护规则**：
> 1. 新增功能时，在代码入口处添加 `// DESIGN: <doc>#<anchor>` 注释
> 2. 若索引中无对应条目，根据功能与阶段的相关程度补充到相应文档
> 3. 定期用 `grep` 检查代码中 DESIGN 注释与索引的一致性

---

## 按代码文件索引

| 代码文件 | 设计文档 | 说明 |
|---|---|---|
| `src/extension.ts` | `v2-phase2-implementation.md#extensionts` | 扩展激活、命令注册、状态恢复 |
| `src/store.ts` | `v2-phase2-implementation.md#storets` | Redux-like 状态管理、reducer 逻辑 |
| `src/config.ts` | `v2-phase2-implementation.md#configts` | 配置读取、默认值、变更监听 |
| `src/calc.ts` | `v2-local-estimation-design.md#quota-percentage-resolution` | 本地估算算法、格式化函数、额度重置解析 |
| `src/types.ts` | `v2-phase2-implementation.md#typests` | 全局类型定义 |
| `src/providers/claude/localParser.ts` | `v2-local-estimation-design.md` | Claude 日志递归扫描与模型归属过滤 |
| `src/providers/kimi/localParser.ts` | `v2-local-estimation-design.md` | Kimi 原生会话及 Claude 内 Kimi 日志合并 |
| `src/providers/glm/index.ts` | `v2-provider-abstraction.md#glm-provider` | GLM 本地日志统计与占位配额接口 |
| `src/providers/glm/auth.ts` | `v2-provider-abstraction.md#glm-provider` | GLM 手动登录链接、API Key 输入与安全保存 |
| `src/providers/glm/api.ts` | `v2-provider-abstraction.md#glm-provider` | 智谱国内站个人 Coding Plan 只读配额查询 |
| `src/providers/glm/pricing.ts` | `v2-provider-abstraction.md#glm-pricing` | GLM 按模型的人民币 API 等价费率与自定义覆盖 |
| `src/providers/base/types.ts` | `v2-provider-abstraction.md#provider-interfaces` | Provider 协议及可选配额窗口标识 |
| `src/providers/claude/pricing.ts` | `v2-provider-abstraction.md#claude-pricing` | Claude 各版本标准定价与缓存费率 |
| `src/providers/codex/api.ts` | `v2-provider-abstraction.md#codex-api` | 官方只读用量、提前重置同步 |
| `src/providers/codex/pricing.ts` | `v2-provider-abstraction.md#codex-pricing` | Codex / OpenAI 各模型标准定价 |
| `src/providers/kimi/auth.ts` | `v2-provider-abstraction.md#kimi-auth` | 新旧 Kimi Code 共享登录、独立 OAuth 与异常反馈 |
| `src/providers/kimi/pricing.ts` | `v2-provider-abstraction.md#kimi-pricing` | Kimi 标准版、高速版及旧日志 fallback |
| `src/i18n.ts` | `CODING_STANDARDS.md#5-i18n-强制规范` | 翻译字典、语言切换 |
| `src/utils.ts` | `v2-phase2-implementation.md` | 通用工具（日志、SecretStorage） |
| `src/presenters/statusBar.ts` | `v2-phase2-implementation.md#presentersstatusbarts` | 状态栏渲染、tooltip、暂停交互 |
| `src/presenters/dashboard.ts` | `v2-dashboard-design.md` | Dashboard WebView、数据可视化 |
| `src/services/apiService.ts` | `v2-provider-abstraction.md` | API 请求、配额数据解析 |
| `src/services/authService.ts` | `v2-phase2-implementation.md#servicesauthservicets` | OAuth/API Key 认证、token 缓存 |
| `src/services/cacheService.ts` | `v2-phase2-implementation.md#servicescacheservicets` | 磁盘缓存读写、schema 版本管理、窗口锚点持久化 |
| `src/services/localUsageService.ts` | `v2-local-estimation-design.md` | 本地 JSONL 扫描、用量聚合 |
| `src/services/historyService.ts` | `v2-phase3-implementation.md#serviceshistoryservicets` | Dashboard 聚合、总 Token、热力图和成本曲线 |
| `src/services/scheduler.ts` | `v2-phase2-implementation.md#servicesschedulerts` | 长短 tick 调度、自动刷新 |
| `src/services/apiHistoryService.ts` | `v2-phase2-implementation.md#servicesapihistoryservicets` | 估算器历史 JSONL 磁盘读写（api + short tick） |

---

## 按功能模块索引

### 核心架构
- **状态管理**：`v2-rebuild-design.md` → `src/store.ts`
- **Provider 抽象**：`v2-provider-abstraction.md` → `src/services/apiService.ts`, `src/services/authService.ts`
- **配置系统**：`v2-phase2-implementation.md#configts` → `src/config.ts`, `package.json`

### 显示层
- **状态栏**：`v2-phase2-implementation.md#presentersstatusbarts` → `src/presenters/statusBar.ts`
- **Dashboard**：`v2-dashboard-design.md` → `src/presenters/dashboard.ts`
- **i18n**：`CODING_STANDARDS.md#5-i18n-强制规范` → `src/i18n.ts`

### 数据层
- **API 配额**：`v2-provider-abstraction.md` → `src/services/apiService.ts`
- **本地估算**：`v2-local-estimation-design.md` → `src/services/localUsageService.ts`, `src/calc.ts`
- **缓存**：`v2-phase2-implementation.md#servicescacheservicets` → `src/services/cacheService.ts`
- **窗口锚点**：`v2-phase2-implementation.md#11-当前窗口锚点策略` + `v2-dashboard-design.md#43-cost-curve-card可折叠` → `src/services/scheduler.ts`, `src/services/cacheService.ts`, `src/presenters/dashboard.ts`

### 调度与刷新
- **Scheduler**：`v2-phase2-implementation.md#servicesschedulerts` → `src/services/scheduler.ts`
- **暂停/恢复**：`v2-phase2-implementation.md#extensionts` → `src/extension.ts`, `src/presenters/statusBar.ts`

### 编码规范
- **通用规范**：`CODING_STANDARDS.md` → `src/` 全部文件
- **测试规范**：`v2-test-design.md` → `test/` 全部文件
- **发布流程**：`.kimi/skills/vscode-extension-release-workflow/SKILL.md` → `bin/`, `package.json`

---

## 快速检查脚本（PowerShell）

```powershell
# 1. 列出代码中所有 DESIGN 注释
Write-Host "=== 代码中的 DESIGN 标记 ==="
grep -rn "DESIGN:" src/

# 2. 检查最近修改的代码文件对应的设计文档
Write-Host "`n=== 最近修改的文件（git diff --name-only）===""
git diff --name-only HEAD~1 | ForEach-Object {
    $file = $_
    Write-Host "`n文件: $file"
    # 在索引中查找匹配
    $match = Select-String -Path docs/INDEX.md -Pattern $file
    if ($match) {
        $match | ForEach-Object { Write-Host "  -> $($_.Line)" }
    } else {
        Write-Host "  -> 未在索引中找到，需要补充"
    }
}
```

## 火山模块（0.6.23）

| 代码文件 | 设计文档 | 说明 |
|---|---|---|
| `src/providers/volcengine/index.ts` | `v2-provider-abstraction.md#volcengine-provider` | 火山本地统计供应商 |
| `src/providers/volcengine/pricing.ts` | `v2-provider-abstraction.md#volcengine-pricing` | 人民币单价、峰谷及未定价模型 |
| `src/providers/registry.ts` | `v2-provider-abstraction.md#provider-registry` | 火山注册入口 |

其余变更沿用上方映射：calc.ts / ClaudeLocalParser / LocalUsageService 同步本地估算设计；config.ts / statusBar.ts 同步 Phase 2；base/types.ts 同步 Provider 协议；dashboard.ts 同步 Dashboard；i18n.ts 同步编码规范。

## 火山认证（0.6.26）

| 代码文件 | 设计文档 | 说明 |
|---|---|---|
| src/providers/volcengine/auth.ts | v2-provider-abstraction.md#volcengine-auth | API Key 输入、SecretStorage 与私有退出 |

extension.ts / base/types.ts 对应 Phase 2 和 Provider 协议；i18n.ts 对应编码规范，均同步登录与退出行为。

## 火山 Coding Plan 查询（0.6.27）

| 代码文件 | 设计文档 | 说明 |
|---|---|---|
| src/providers/volcengine/api.ts | v2-provider-abstraction.md#volcengine-api | 个人 Coding Plan 只读额度查询 |
| src/providers/volcengine/signing.ts | v2-provider-abstraction.md#volcengine-api | 固定 OpenAPI V4 请求签名 |

认证与 index.ts 同步 Provider 设计，calc.ts 同步本地估算，types.ts / base/types.ts / statusBar.ts 同步 Phase 2，dashboard.ts 同步 Dashboard，i18n.ts 同步编码规范。

## Kimi 月度用量（0.6.30）

| 代码文件 | 设计文档 | 说明 |
|---|---|---|
| src/providers/kimi/api.ts | v2-provider-abstraction.md#kimi-api | 官方新版月度/旧版限额查询 |

calc.ts 同步本地估算设计，types.ts / base/types.ts 同步 Phase 2 和 Provider 协议，Dashboard / 状态栏 / i18n 分别同步各自设计文档。

## DeepSeek 官方（0.6.35）

| 代码文件 | 设计文档 | 说明 |
|---|---|---|
| src/providers/deepseek/index.ts | v2-provider-abstraction.md#deepseek-provider | 独立官方供应商 |
| src/providers/deepseek/localParser.ts | v2-provider-abstraction.md#deepseek-provider | DeepSeek Harness (`~/.dsh/sessions`) 多帧 zstd 本地解析与 Claude 日志合并 |
| src/providers/deepseek/api.ts | v2-provider-abstraction.md#deepseek-provider | 官方只读余额 API |
| src/providers/deepseek/auth.ts | v2-provider-abstraction.md#deepseek-provider | API Key 验证、私有存储和退出 |
| src/providers/deepseek/pricing.ts | v2-provider-abstraction.md#deepseek-provider | Flash/Pro、CNY/USD、峰谷价格 |

calc.ts 同步本地估算；config.ts、types.ts、statusBar.ts 同步 Phase 2；base/types.ts、registry.ts 同步 Provider；dashboard.ts 同步 Dashboard；i18n.ts 同步编码规范；test/deepseek.test.ts 同步测试设计。

## 有界 JSONL 读取（0.6.37）

| 代码文件 | 设计文档 | 说明 |
|---|---|---|
| src/services/localUsageService.ts | v2-local-estimation-design.md | 64 KiB 流式读取与记录大小上限 |
| src/providers/claude/localParser.ts | v2-local-estimation-design.md | Claude 多渠道流式扫描 |
| src/providers/kimi/localParser.ts | v2-local-estimation-design.md | 原生 Kimi 流式扫描 |
| src/providers/codex/localParser.ts | v2-provider-abstraction.md#codex-local-parser | 原生 Codex 用量/额度流式读取 |
| test/jsonlStreaming.test.ts | v2-test-design.md#bounded-jsonl-reading | 有界读取与三种格式回归 |

## Kimi 网页会员额度（0.6.38）

| 代码文件 | 设计文档 | 说明 |
|---|---|---|
| src/providers/kimi/membershipApi.ts | v2-provider-abstraction.md#kimi-web-membership | 订阅页实际会员统计接口 |

kimi/api.ts、kimi/auth.ts、kimi/index.ts 同步 Provider；calc.ts 同步本地估算；types.ts、base/types.ts、extension.ts、statusBar.ts 同步 Phase 2 和 Provider；dashboard.ts 同步 Dashboard；i18n.ts 同步编码规范；kimiMembership.test.ts 同步测试设计。

## Kimi 网页续期及月度组成（0.6.39）

kimi/auth.ts、kimi/api.ts、kimi/membershipApi.ts、kimi/index.ts 对应 v2-provider-abstraction.md#kimi-web-membership；calc.ts 对应 v2-local-estimation-design.md；dashboard.ts 对应 v2-dashboard-design.md；types.ts 对应 v2-phase2-implementation.md；i18n.ts 对应 CODING_STANDARDS.md；kimiMembership.test.ts 对应 v2-test-design.md。

## DeepSeek 网页账单（0.6.43）

| 文件 | 文档 | 说明 |
|---|---|---|
| src/providers/deepseek/webApi.ts | v2-provider-abstraction.md#deepseek-web-billing | 网页消费/充值只读接口 |
| test/deepseekWeb.test.ts | v2-test-design.md#deepseek-web-billing | 账号账单、凭据隔离、比例及 UI 回归 |

其余修改映射：deepseek/api.ts、auth.ts、index.ts、base/types.ts 对应 Provider；calc.ts 对应本地估算；dashboard.ts 对应 Dashboard；types.ts、extension.ts、statusBar.ts 对应 Phase 2；i18n.ts 对应编码规范。

## DeepSeek 自然日统计（0.6.56）

calc.ts、localUsageService.ts 对应本地估算设计；scheduler.ts 对应 Phase 2；historyService.ts 对应 Phase 3；dashboard.ts 对应 Dashboard；i18n.ts 对应编码规范。新增 test/deepseekCalendar.test.ts 对应 v2-test-design.md#deepseek-calendar。官网逐日核对与统计范围说明保存在 v2-dashboard-design.md，详细分类数据为 docs/deepseek-usage-comparison.csv。原始使用记录目录与 ZIP 通过 .vscodeignore 排除打包。

## DeepSeek 官网红线（0.6.64）

| 文件 | 设计文档 | 说明 |
|---|---|---|
| `test/deepseekCostCurve.test.ts` | `v2-test-design.md#deepseek-official-cost-curve` | 官网费用、缓存、超时和独立加载回归 |

calc.ts 对应本地估算；deepseek/webApi.ts、base/types.ts 对应 Provider；dashboard.ts 对应 Dashboard；extension.ts、types.ts 对应 Phase 2；i18n.ts 对应编码规范；dashboard.test.ts 对应测试设计。官网费用不写入本地用量，不新增磁盘访问。

0.6.65 新增 `test/deepseekCurrentCost.test.ts` → `v2-test-design.md#deepseek-current-website-cost`，覆盖顶部本地/官网金额、独立加载和跨日隔离。calc.ts、dashboard.ts、types.ts、i18n.ts 分别同步本地估算、Dashboard、Phase 2 和编码规范。

0.6.75 新增 `test/deepseekTooltip.test.ts` → `v2-test-design.md#deepseek-compact-tooltip`。statusBar.ts 对应 Phase 2，calc.ts 对应本地估算，i18n.ts 对应编码规范；专用悬停仅读内存状态，不新增磁盘/网络入口。

0.6.81 手动刷新涉及 extension.ts、dashboard.ts、deepseek/webApi.ts，分别同步 Phase 2、Dashboard 和 Provider 设计。CCS 模型归属和计价涉及 calc.ts，同步本地估算与 Provider 设计。回归位于 `deepseekCurrentCost.test.ts` 和 `deepseek.test.ts`。

### Codex reset

`src/providers/codex/reset.ts` → [公开预告](v2-provider-abstraction.md#codex-reset)，`test/codexReset.test.ts`、`test/mocks/vscode.ts` → [测试](v2-test-design.md#codex-reset)。Dashboard、calc、types、i18n 分别见仪表盘、本地估算、Phase 2 和编码规范同名小节。

0.6.97 的 extension.ts、store.ts、types.ts、presenters/statusBar.ts 对应 v2-phase2-implementation.md#codex-reset。两个界面共享同一份预告。

### Codex weekly start

0.6.98 的 Codex 七日统计涉及 calc.ts、localUsageService.ts（[本地估算](v2-local-estimation-design.md#codex-weekly-start)），scheduler.ts（[调度](v2-phase2-implementation.md#codex-weekly-start)），providers/base/types.ts、providers/codex/localParser.ts（[日志](v2-provider-abstraction.md#codex-weekly-start)）。codexUsage、scheduler 和 jsonlStreaming 对应[回归测试](v2-test-design.md#codex-weekly-start)。

## Kimi K3.2 Flash 与周额度（0.6.99）

src/calc.ts 对应 v2-local-estimation-design.md，src/providers/kimi/pricing.ts 与额度接口对应 v2-provider-abstraction.md 的 Kimi pricing 和 Kimi API。test/modelPricing.test.ts 与 test/kimiApi.test.ts 对应 v2-test-design.md。
