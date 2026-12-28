# AI Status Hub 编码强制规范

## AutoDL 双语提示

AutoDL 的费率、官网金额和异常状态采用中英双语悬停提示。账单链接和连接按钮用简短的本地化文字。VS Code 的连接弹窗说明在 Network 的 Filter 中输入 `info`，再从 `user/info` 复制 Authorization 请求头值。

0.6.76：状态栏今日官网费用标题维护英文 Website · 1D、中文“官网 · 今日”，加载/错误复用既有双语短状态；费用与采集时间从独立快照格式化，不将未知官网 Token/请求数显示为零。账户和 Token 图形使用显式表格行保证布局，不依赖 Markdown 普通换行。

0.6.75：DeepSeek 悬停中的账号资金、已用、余额拆分、本地用量、Token/请求/估算费用、颜色图例与短统计范围说明同时维护中英文；复杂表格和图形格式封装在 calc.ts，Presenter 仅读 Store 并选择布局。悬停避免常驻大段公式，详细账号校正说明继续放在仪表盘帮助中。

0.6.74：提交前检查修正 DeepSeek CURRENT USAGE 帮助气泡中的过时文字，明确账号总额手动校正、官网周期费用使用已存会话独立自动刷新，中英同步，避免宣称网站仅在手动校正时查询。

0.6.72：刷新按钮的时间提示精简为英文 `{0}s`、中文 `{0}秒`，移除 ago/前；底部更新时间说明保持原样。

0.6.71：dashboard.costCurve5h 中英统一为 5H，周标题保持 7D；曲线日期/小时控件移除可见缩写标签，以现有 date/hour 双语键提供无障碍名称。

0.6.70：deepseek.dayCurve 中英统一为 1D，dashboard.costCurve7d 中英统一为 7D；去除 curve/曲线，保持周期单位大写及双语一致。

0.6.67：新增 dateShort/hourShort 与 range5h/range7d 双语键，分别使用 D/H、5H/7D；window30d 双语统一为 30D。缩写限定于曲线控件和详细/历史窗口按钮，完整日期、小时及 CURRENT USAGE 标签保留。DeepSeek 官网曲线状态放在红色金额悬停提示中，不再常驻独立说明行。

0.6.66：DeepSeek 顶部费用悬停说明中英同步注明“同一周期刷新等待时保留上次金额”；刷新只更新状态说明，不将既有数值反复替换为加载占位。

0.6.65：CURRENT USAGE 的本地/官网费用只用斜线分隔，官网金额为红色；中英悬停说明明确顺序、当前自然日范围、全账号统计和延迟。网络不可用用“—”占位，详细说明不常驻页面，格式化金额通过 calc.ts 生成。

0.6.64：DeepSeek 官网曲线的本地/官网图例、加载中、未连接、认证失效、暂不可用、空数据和账号范围悬停说明同时维护中英双语。账号总额仍为手动校正，官网曲线独立自动查询；校正弹窗与账号说明同步这一差异。页面只显示短状态，详细范围、延迟与连接方法放在悬停提示，不回显凭据和服务端异常正文。

0.6.29 火山费用说明精简为“API estimate; excludes unpriced models.”（5 个英文单词，不超过 8 个），中文同步为“API 估算，不含未定价模型。”。Dashboard 和状态栏共用此提示，详细计费及分流规则保留在使用文档。

0.6.21 GLM 费用说明精简为“API estimate only; Coding Plan uses weighted credits.”（8 个英文单词），中文为“仅 API 估算；套餐按加权积分计量。”，保持双语同步。

0.6.20 GLM 费用标签使用简短的 Cost / 费用，中英文同时更新；API 等价费用的含义由独立说明文本表达，避免表头和金额前缀过长。

0.6.19 费用语义：GLM 的 i18n 标签同时维护中英文“API 等价费用（估算）”及其与套餐扣款/积分的区别；不能将标准 API 参考价计算值标记为账户实际扣费。

0.6.18 本地用量显示术语：i18n.ts 的“本地日志用量”“总 Token（含缓存）”“输入 Token（不含缓存）”及今日/配额窗口口径说明同时维护中英文，避免将未缓存输入误认为总输入或将本机副本视为账号完整用量。

0.6.17 GLM 配额接入说明：i18n.ts 中的连接验证、密钥失败、个人套餐缺失、HTTP 和网络错误提示必须同时维护中英文；服务端原始消息及密钥不得直接作为用户提示或日志输出。

> **本规范对 `src/` 下所有模块具有强制约束力。**
> 任何新增代码、重构、Bug 修复都必须通过本规范检查清单后方可合入。

---

## 1. 磁盘访问隔离（铁律）

**只有 `LocalUsageService` 和 `CacheService` 可以访问磁盘。**

| 模块 | 能否访问磁盘 | 说明 |
|---|---|---|
| `LocalUsageService` | ✅ | 唯一读取 `~/.kimi/sessions` 的模块 |
| `CacheService` | ✅ | 读写 `~/.kimi/ai-status-hub-cache-v2.json` |
| `Scheduler` | ✅ 间接 | 调用 `LocalUsageService` / `CacheService`，本身不直接 IO |
| `StatusBarPresenter` | ❌ | 只从 `store.getState()` 读取 |
| `DashboardPanel` | ❌ | 只从 `store.getState()` 读取 |
| `ApiService` / `AuthService` | ✅ 网络 | 允许 HTTP 请求，但禁止本地磁盘 IO（除 SecretStorage） |

**违规示例**：
```typescript
// ❌ 禁止 —— Presenter 直接访问磁盘
import { LocalUsageService } from '../services/localUsageService';
const usage = await LocalUsageService.getInstance().getLocalUsage();
```

**正确做法**：
```typescript
// ✅ 正确 —— 从内存 state 读取
const lu = store.getState().localEstimate;
```

---

## 2. 数据保留周期

### 2.1 配置项

`aiStatusHub.dataRetentionDays`：控制 LocalUsageService 保留历史 entries 的天数。

- **默认值**：365
- **范围**：30 – 3650（约 10 年）
- **单位**：天

### 2.2 过滤规则

`LocalUsageService.scanAllFiles()` 在解析 entry 后，必须丢弃超出 retention 的数据：

```typescript
const retentionStart = now - dataRetentionDays * 24 * 3600 * 1000;
if (entry.timestamp < retentionStart) continue; // 丢弃过期数据
```

聚合窗口（today / 5h / 7d）保持不变，只受 retention 上限控制。

---

## 3. 内存预算（双红线）

### 3.1 新增数据字段前必须做内存估算

新增字段（包括新增聚合指标、新增时间窗口、新增列式数组）前，按以下公式计算：

| 指标 | 公式 | 红线 |
|---|---|---|
| **年日均用量** | 有效天（用量 > 0 的天）总内存 ÷ 有效天数 | × dataRetentionDays ≤ **200MB** |
| **年内日最大用量** | 全年单日最大内存峰值 | × dataRetentionDays ≤ **400MB** |

> **注意**：年日均用量只统计**有效天**（用量 > 0 的天），0 用量天不纳入平均。

### 3.2 计算示例

假设用户实际数据（17 天有效）：
- 有效天总内存：1.05 MB
- 有效天数：17
- 年日均用量：1.05MB ÷ 17 ≈ **62 KB/天**
- 年内日最大用量：**242 KB**

标准年（365 天）：
- 62KB × 365 ≈ **22.6 MB** < 200MB ✅
- 242KB × 365 ≈ **86.3 MB** < 400MB ✅

### 3.3 超过红线的处理流程

如果任一指标超过红线：
1. **停止新增**，不得自行合入
2. **向用户报告**：
   - 当前内存估算结果
   - 超标指标和超标倍数
3. **给出可行建议**（至少提供 2 种）：
   - 缩短 `dataRetentionDays`
   - 改用列式存储（Struct-of-Arrays）
   - 数据采样（如只保留每 N 条）
   - 压缩存储（如用 TypedArray）
4. **等待用户确认**后方可继续

---

## 4. 格式化统一封装

**所有可能被多处使用的格式化、计算、显示逻辑必须封装为纯函数，统一放在 `src/calc.ts`。**

禁止在 Presenter、Service 或前端脚本中内联格式化逻辑。

### 4.1 已封装函数清单

| 函数 | 用途 | 使用位置 |
|---|---|---|
| `fmtDuration(totalSeconds)` | 时间格式（`2d03h` / `45m30s` / `5s`） | tooltip、dashboard、状态栏 |
| `fmtHours(hours)` | 小时 → 格式化时长 | tooltip 重置时间 |
| `fmtTokens(n)` | Token 数（`1.2M` / `3.5k`） | tooltip 表格、dashboard |
| `fmtCost(rmb)` | 成本（`¥12.34`） | tooltip 表格、dashboard |
| `formatPercent(pct, decimals)` | 百分比（`25.3%`） | 状态栏、dashboard |
| `formatPercentPadded(pct, decimals)` | 固定宽度百分比（` 25.34%`） | tooltip |
| `buildBar(util, width)` | Unicode 进度条 | 状态栏、tooltip |
| `drawBorderTable(header, rows, align)` | CJK 感知的边框表格 | tooltip |

### 4.2 前端 WebView 中的处理

Dashboard 的 WebView 无法直接导入后端模块。当前方案：
- `fmtDuration` 和 `formatPercent` 已内联到前端 `<script>` 中
- **禁止新增内联函数**；如需新增，必须先在后端 `calc.ts` 中定义，再同步内联到前端

---

## 5. i18n 强制规范

**所有用于显示的字符串（除纯数值、单位符号如 `%`、`¥`、`#`）必须通过 `makeT()` 翻译，禁止硬编码。**

### 5.1 已支持语言

- `en`（英文）
- `zh-CN`（简体中文）

### 5.2 添加新字符串的流程

1. 在 `src/i18n.ts` 的 `dict.en` 和 `dict['zh-CN']` 中同时添加键值对
2. 在代码中使用 `t('key')` 调用
3. **禁止只添加一种语言**（必须双语同时添加）

### 5.3 硬编码字符串检查清单

以下硬编码字符串已在 v0.1.5 中全部修复为 i18n 键：

| 位置 | 原硬编码 | i18n 键 | 修复版本 |
|---|---|---|---|
| statusBar.ts | `'Resume auto-refresh'` | `tooltip.resumeAutoRefresh` | v0.1.5 |
| statusBar.ts | `'Pause auto-refresh'` | `tooltip.pauseAutoRefresh` | v0.1.5 |
| statusBar.ts | `'Quota Summary'`（fallback） | `tooltip.table.quotaSummary` | v0.1.5 |
| statusBar.ts | `'Parallel'`（fallback） | `tooltip.table.col.parallel` | v0.1.5 |
| dashboard.ts | `'Loading…'` | `dashboard.loading` | v0.1.5 |
| dashboard.ts | `'5h window'` | `dashboard.window5h` | v0.1.5 |
| dashboard.ts | `'7d window'` | `dashboard.window7d` | v0.1.5 |
| dashboard.ts | `'just now'` | `dashboard.justNow` | v0.1.5 |
| dashboard.ts | `'m ago'` | `dashboard.minutesAgo` | v0.1.5 |
| dashboard.ts | `'Last updated: '` | `dashboard.lastUpdated` | v0.1.5 |

> 新增显示字符串时，必须同步添加到 `src/i18n.ts`（中英双语），并更新本清单。

---

## 6. 异常防护与防崩溃规范

**凡是可能引发异常的操作，必须添加 `try-catch` 或等效的错误处理机制，禁止裸抛异常导致扩展崩溃。**

### 6.1 必须加 try-catch 的场景（强制）

| 场景 | 示例 | 处理方式 |
|---|---|---|
| 磁盘 IO | `fs.readFileSync`、`fs.readdirSync` | `try-catch` + 返回安全默认值 |
| 网络请求 | `fetch`、`axios`、HTTP API | `try-catch` + 降级到缓存或显示错误状态 |
| JSON 解析 | `JSON.parse` | `try-catch` + 返回 `{}` / `[]` |
| 正则匹配（动态输入）| `new RegExp(userInput)` | `try-catch` + 使用转义后的备用正则 |
| 类型转换（外部数据）| `Number(x)`、`BigInt(x)` | 先校验再转换，异常时返回默认值 |
| 数组/对象访问（不确定键）| `arr[i]`、`obj[key]` | 先做 `in` / `hasOwnProperty` 检查 |
| 第三方库调用 | VS Code API、外部 npm 包 | `try-catch` + 记录日志，禁止向上抛 |

### 6.2 防御性编程清单

- **空值检查**：对函数参数、API 返回值、`store.getState()` 中的可选字段，使用 `??` 或 `?.` 提供默认值
  ```typescript
  // ✅ 正确
  const usage = store.getState().localEstimate?.today ?? { inputTokens: 0, outputTokens: 0 };
  // ❌ 错误
  const usage = store.getState().localEstimate.today; // 可能 undefined 导致崩溃
  ```

- **边界检查**：数组索引、字符串 slice 前确认长度
  ```typescript
  // ✅ 正确
  const item = i < arr.length ? arr[i] : fallback;
  // ❌ 错误
  const item = arr[i]; // i 可能越界
  ```

- **异步错误必须处理**：所有 Promise 必须 `await` 并包裹 `try-catch`，或至少附加 `.catch()`
  ```typescript
  // ✅ 正确
  async function refresh() {
    try { await api.fetch(); } catch (e) { log.error('refresh failed', e); }
  }
  // ❌ 错误
  api.fetch(); // 未处理的 rejection 会导致扩展崩溃
  ```

- **定时器生命周期管理**：所有 `setInterval`、`setTimeout` 必须在 `deactivate()` / `dispose()` 中清理
  ```typescript
  private intervalId: NodeJS.Timeout | undefined;
  start() { this.intervalId = setInterval(() => {...}, 1000); }
  dispose() { if (this.intervalId) { clearInterval(this.intervalId); this.intervalId = undefined; } }
  ```

- **事件监听器必须移除**：`vscode.Disposable`、DOM `addEventListener` 都要在卸载时清理

- **外部数据校验**：API 响应、文件内容、用户输入必须先校验类型和范围，再使用
  ```typescript
  // ✅ 正确
  if (!data || typeof data.tokens !== 'number' || data.tokens < 0) { return fallback; }
  // ❌ 错误
  const tokens = data.tokens; // data 可能是 null 或格式不符
  ```

- **WebView 消息校验**：Dashboard 与后端通信时，必须校验消息 `command` 字段，拒绝未知指令
  ```typescript
  // ✅ 正确
  if (message.command === 'refresh') { ... }
  else { log.warn('unknown command', message.command); }
  // ❌ 错误
  this[message.command](); // 任意命令执行风险
  ```

- **禁止阻塞主线程**：大量数据计算（如大文件解析）应使用 chunked 处理或 worker，避免 UI 冻结

- **资源释放**：文件句柄、网络连接、临时变量在使用完毕后及时释放或置为 `undefined`

### 6.3 错误处理原则

1. **优雅降级**：发生异常时，返回安全默认值或进入降级模式，禁止向上抛导致扩展崩溃
2. **日志记录**：所有 caught 异常必须记录（`console.error` 或日志系统），便于排查
3. **用户感知**：影响用户体验的错误（如网络失败）应在状态栏或 tooltip 中给出简要提示
4. **静默失败**：非核心功能（如缓存刷新）失败时，允许静默降级，不打扰用户

---

## 7. 审查检查清单

提交代码前，逐条确认：

- [ ] 没有 Presenter 直接导入 `LocalUsageService`
- [ ] 没有内联 `padStart` / `padEnd` / `toFixed` 格式化逻辑
- [ ] 没有新增未受 `dataRetentionDays` 限制的 entries 缓存
- [ ] 新增字段前已做内存估算，双红线均满足
- [ ] 所有新增/修改的显示字符串已添加到 `src/i18n.ts`（中英双语）
- [ ] 所有百分比显示统一使用 `formatPercent`（后端）或内联 `formatPercent`（前端）
- [ ] **所有可能异常的调用（IO、网络、JSON.parse、第三方库）已加 `try-catch`**
- [ ] **所有异步操作已处理 rejection，没有裸 `api.fetch()`**
- [ ] **所有 `setInterval` / `setTimeout` 已在 `dispose()` 中清理**
- [ ] **外部数据（API、文件、用户输入）已有类型/范围校验**
- [ ] 66+ 测试全部通过
- [ ] `node esbuild.js --production` 编译成功

### 0.6.0 双语状态栏与多实例约定

新增 `dashboard.providers`、`dashboard.showProvider`、`tooltip.loginCommand`、`statusBar.signIn`、`statusBar.authExpired`、`statusBar.authFailed`，均同时维护 en/zh-CN，并由 makeT 使用。状态栏双窗口文本与周剩余配色分别封装到 calc.ts 的 formatProviderStatus、remainingQuotaColor，Presenter 不内联计算。

扩展多 Provider 编排仅实例化与调用已有磁盘服务，不引入直接磁盘访问。多实例估算内存预算见 v2-phase2-implementation.md 的“多 Provider 运行实例”章节。

### 0.6.5 Kimi 登录提示

新增 dashboard.signIn 及 kimi.loginStarting/loginReused/loginUnavailable/loginCode/loginBrowserFailed/loginFailed/loginSuccess/loginTimeout，均提供 en/zh-CN，并通过 makeT 使用。AuthProvider 的共享凭据磁盘读取已移入 CacheService；日志不记录 token、refresh token 或服务器响应正文。

### 0.6.6 Codex 用量错误提示

新增 codex.usageHttpError、codex.usageMissing、codex.usageFailed，英文与简体中文同时维护；Codex API 通过 makeT 生成错误提示，不输出服务器正文或认证 token。

### 0.6.23 火山 i18n

新增 `provider.volcengine`、`volcengine.localOnly`、`volcengine.costExplanation`，中英文同时维护；“火山”为用户指定名称。状态栏及 Dashboard 共用费用限制说明，避免将未配置 K2.8 费率时的部分估算误解为完整账单。

0.6.24 火山双语费用说明同步调整：裸名 GLM 5.3 按配置的渠道切换时间分流，Kimi 仍需指定模型或会话归属。

0.6.25 同步火山双语说明：Kimi 按已核实的渠道名称自动分流，手动归属配置仅作覆盖，不再要求用户必须配置两个火山 Kimi 型号。

0.6.26 火山登录新增双语键：volcengine.enterKey、keyPrompt、keySaved、keySaveFailed、signOutFailed。输入框使用密码模式，取消不修改凭据；成功文案只声明安全保存与本地刷新，明确未验证密钥或查询配额。失败文案不包含第三方异常或密钥。

0.6.27 火山双语文案新增 Coding Plan 连接指引、AK/SK 输入提示、验证成功、无查询凭据、鉴权拒绝、HTTP/网络及缺少套餐提示、订阅月标签。模型 API Key 与账户 AK/SK 明确区分；失败不显示底层错误/响应原文。SecretStorage 仅在认证模块访问，签名固定发送到官方域名，任何密钥不写日志或 WebView。

0.6.28 新增 volcengine.quotaTlsError 中英双语提示：排查证书链、域名和时间；组织代理仅通过核实来源的 CA 与 NODE_EXTRA_CA_CERTS 配置信任，不引导用户关闭证书校验。火山请求显式 rejectUnauthorized=true，避免进程环境关闭 TLS 验证。

0.6.30 Kimi 新增双语标签 dashboard.kimiMonthTotal / kimiMonthCode 与用量查询认证、HTTP、无有效窗口和网络错误提示。共享月度额度与 Code 月度额度不能混称，也不能将加油包月预算标作套餐额度；保留火山费用说明的 5 词短文案。

0.6.31 新增 kimi.monthlyUnavailable / viewMonthlyQuota 中英文文案：缺失月度数据时明确显示未获取与官方查看入口，不再完全隐藏共享月池。日志只记录标准字段可用性布尔值和扩展版本，不记录密钥、用户用量值或响应正文。

## 0.6.34：退出错误文案

新增 glm.signOutFailed 中英双语文案，由 makeT() 显示；不将 SecretStorage 底层错误或凭据写入界面。

## 0.6.35：DeepSeek 双语显示

provider.deepseek 与 deepseek.* 提供中英双语登录、余额、错误和成功文案，通过 makeT 显示。余额文本在 calc.ts 的 formatAccountBalance 格式化，Dashboard 和状态栏共享；服务不直接拼接显示金额或记录凭据。

## 0.6.38：Kimi 网页会员双语与凭据

新增 kimi.web*、连接/打开/令牌输入、月池到期和 dashboard.kimiMonthCodeShare 中英双语文案。登录指引明确凭据敏感、仅输入密码框、使用与 Coding 相同账号，不要求发送到聊天。网络、JSON、SecretStorage 失败只显示固定翻译，不输出异常正文。

## 0.6.39：登录指引与月度分段显示

kimi.webLoginSteps / webRefreshPrompt 中英双语说明 F12 和 Key 对应 Value，以及可选刷新凭据；不要求用户分享凭据。dashboard.kimiMonthKimi / kimiMonthCodeLegend / kimiMonthSegment 提供图例和悬停详情，百分比及份额说明由 calc.ts 的 formatKimiMonthlyBreakdown 格式化；Presenter 仅传递数据，WebView 仅绑定已格式化文本。

## 0.6.40：简短月度提示与图例

kimi.monthlyUnavailable 中英文同步简化，英文 Monthly usage unavailable. Refresh or reconnect. 共 6 个单词。dashboard.kimiMonthLegend 双语模板接收产品标签和已格式化百分比；格式化继续位于 calc.ts。

## 0.6.43：DeepSeek 网页账单双语与敏感信息

deepseek.web* 中英双语覆盖连接、F12/Network/请求头 Value 步骤、密码输入、失效重连、数据延迟和比例口径。余额文案区分充值余额与累计充值。格式化集中在 calc.ts；账单错误不显示第三方原文，不把 Authorization、Cookie、订单标识写入日志或 WebView。新入口使用独立 SecretStorage，不在 settings.json 中存密钥。

## 0.6.44：页面说明长度规则

AGENTS.md 新增仪表盘长说明默认收进气泡/帮助图标的规则。DeepSeek 的校正、Edit Setting、紧凑金额摘要、基础费用与初始金额口径、保存/校验失败均中英双语，使用 makeT。金额和百分比格式化保留在 calc.ts，不在 Provider/Presenter 中拼接显示金额；页面布局只绑定已格式化摘要和 title 详情。

### 0.6.46 金额编辑文案

DeepSeek 的金额选择标签、输入提示、校验及保存失败信息同时提供 en / zh-CN，通过 makeT 获取；Edit Setting 保留用户指定按钮名。金额输入显示未加货币符号的原值，供用户直接修改。

### 0.6.47 金额编辑页面修正

移除 0.6.46 插件内编辑器专用标签、输入提示、校验及错误翻译；金额编辑由 VS Code 标准用户设置页面承担。原校正操作说明及 Edit Setting 按钮翻译保留。

### 0.6.49 紧凑账单控件

金额行使用图标和金额，每项通过独立 title 提供含义，不常驻冗长文字；气泡标签同时提供 Spent/Balance/Total 和 花费/余额/总额。校正按钮图标由 deepseek.calibrateIcon 双语字典提供，操作含义保留在原本地化 title/aria-label 中。

### 0.6.51 状态栏余额图标

deepseek.balanceIcon 在中英文词典中均提供钱袋图标，用于紧凑状态栏余额显示；详细悬停说明继续使用原本地化文字。

### 0.6.52 热力图标题

dashboard.heatmapTokensTitle 更新为 Total token heatmap / 总 Token 热力图，使用原有 makeT 入口，无新增长说明。

## DeepSeek 自然日显示（0.6.56）

i18n.ts 同时提供中英双语 1D、1D 曲线、7D 和 UTC+8 自然日统计提示。页面默认只显示简短标签与本地估算金额；自然日范围及本地日志与官方账单的区别放入悬停提示。日期和曲线时间格式统一在 calc.ts 中实现，WebView 嵌入相同纯函数。

0.6.57：DeepSeek 日/七日费用前缀增加 dayCostIcon / weekCostIcon 中英双语键（1️⃣ / 7️⃣），单行展示。图标不代替悬停中的 1D / 7D 语义；日末 24:00:00 由 calc.ts 的公共格式函数输出。

### Codex reset

codex.earlyReset 使用中英文模板，保留 AIHOT 来源和预计含义，时间由 calc.ts 格式化，页面以 textContent 写入。

### Gemini 双语提示

0.6.102–0.7.6：新增 `provider.gemini`、`gemini.*` 与 `dashboard.thirdParty*` 中英双语浏览器 OAuth 登录、终端标题、回调页提示、凭据存储/登出及配额查询错误文案，统一通过 `makeT()` 显示；不将 OAuth token、refresh token 或上游响应正文写入日志或界面。

> **磁盘隔离例外说明**：`src/providers/gemini/auth.ts` 仅允许只读读取外部 `~/.gemini/oauth_creds.json` 凭据文件，`src/providers/gemini/agyCli.ts` 仅允许只读探测外部 `agy` 可执行文件存在性；不写入外部目录。
