# ChangeLog

## [0.7.30] - 2026-12-31

### Fixed

- **修复 `0.7.29` 双 Agent 审查发现的全部 High 与 Medium 问题**：
  - **历史 `5h` 窗口不再误丢漂移官方点**（`src/presenters/dashboard.ts`）：`matchWindowStart` 仅对当前活跃窗口（`startMs <= now && now < endMs`）启用，过去的历史 `5h` 窗口不受空闲间隔/重置漂移影响。
  - **抽取共享 `trimApiHistory()` 并优化 `Store` 性能**（`src/calc.ts`、`src/services/apiHistoryService.ts`、`src/store.ts`）：消除重复裁剪与双排序（改用双指针线性合并）；`Store` 对单调递增 `short` tick 走 O(N) 快速路径（避免每 5 秒对 10,000 条排序）；无 `api` 记录时允许 `short` 使用至 `cap`（修复 `cap = 1..4` 返回空数组）。
  - **统一半开区间 `[startMs, endMs)`**（`src/services/historyService.ts`、`src/presenters/dashboard.ts`）：`buildOfficialUsageCurve()` 与 `isActiveWindow` 均改为半开区间 `[startMs, endMs)`，与 `buildCostCurve()` 保持一致。
  - **规范与测试**：`test/apiHistoryService.test.ts` 转为纯 CRLF，补充 `cap = 1` 无 `api`、`95 api + 50 short`、`Store.API_HISTORY` 裁剪及 `endMs` 半开边界测试。

### 验证

- 类型检查、667 项测试、生产编译及 VSIX 打包通过。

## [0.7.29] - 2026-12-31

### Fixed

- **修复历史 Cost Curve 看不到官方使用率百分比的两处根因**（`src/services/historyService.ts`、`src/services/apiHistoryService.ts`、`src/store.ts`、`test/apiHistoryService.test.ts`、`test/historyService.test.ts`）：
  - **防止高频 `short` tick 挤掉官方历史**：`mergeApiHistoryEntries()` 与 `Store` 的 `API_HISTORY` 裁剪将 `source !== 'api'` 记录上限钳制为 `min(200, 20% * cap)`，其余槽位全部留给 `source === 'api'` 官方快照（此前 91%+ 为空百分比 `short` 记录，10,000 条仅够保留约 4.7 小时）。
  - **放宽历史 `5h` 窗口起点容差**：`buildOfficialUsageCurve()` 将 `windowStartMs` 容差从 `60s` 放宽至 `30 min`，保留存在数分钟漂移的历史 `5h` 官方点（如 `06:01:46` vs 推算 `06:03:28`），同时仍能剔除跨周期（5h）的上一窗口缓存残留。

### 验证

- 类型检查、666 项测试、生产编译及 VSIX 打包通过。

## [0.7.28] - 2026-12-30

### Fixed

- **全面修复 Kimi 审计确认的高危与中危问题**：
  - **`DeepseekLocalParser` 精确 RFC 8878 帧边界解析**（`src/providers/deepseek/localParser.ts`）：新增 `readZstdFrameLength()` 逐帧解析标准 zstd 与可跳过帧边界，不依赖各 Node 版本 `engine.bytesWritten` 尾字节差异，且不向后跳过残帧；超出 `MAX_READ_BYTES` 时保留已有 `checkpoint` 与缓存 `entries`。
  - **`Scheduler` 超时防永久挂死与过期锚点推进**（`src/services/scheduler.ts`）：超时后递增 `generation` 丢弃迟到结果并立即释放 `tickInFlight`（不再无界 `await operation`）；`tickInFlight` 提前返回时兜底重排 timer；暂停期间不推进 `lastLongTick` 并在恢复时立即刷新；`stateWindowAnchors` 与 `processQuotaData` 滚动推进已过期的正数重置时间。
  - **凭据隔离与命令队列解阻塞**（`src/extension.ts`）：`signOut` 通用分支不再误删 Kimi 独占的 `SecretStorage` 键位（Codex/Claude 改为提示由官方 CLI 管理）；`setApiKey` 明确标注 Kimi、保存后失效缓存并移出全局串行 `enqueue`。
  - **Tooltip 安全转义**（`src/presenters/statusBar.ts`）：新增 `escapeTooltipText()` 对 `state.error` 进行 HTML 与 Markdown 方括号转义，防止 Trusted Tooltip 命令注入。
  - **热力图、配置、本地解析与 Dashboard 修复**（`src/services/historyService.ts`、`src/config.ts`、`src/services/localUsageService.ts`、`src/providers/claude/localParser.ts`、`src/presenters/dashboard.ts`、`src/store.ts`、`src/services/cacheService.ts`、`src/providers/kimi/auth.ts`、`src/providers/gemini/auth.ts`）：
    - 热力图 `7D` / `30D` 周期统计放宽至 365 天预过滤（不再被 90 天截断），按本地日历递减修复跨 DST 丢天，无数据时清空旧柱状图；
    - `ConfigService` 新增 `safeNumber()` 防止非法配置产生 `NaN` 引发 1ms 死循环；
    - `LocalUsageService` 过滤非日历供应商的未来/微秒时间戳（`> now + 5min`）；
    - `ClaudeLocalParser` 将 `seenRequestIds` 占坑移至时间戳校验之后并清洗 token 字符串；
    - `DashboardPanel` 切回可见时全供应商补发数据、`toggleMode` 同步回发 `setDisplayMode`；
    - `CacheService` 改用临时文件 + `rename` 原子写入；`Store` 的 `API_HISTORY` 按 `slice(-maxEntries)` 收缩；`KimiAuthProvider` 与 `GeminiAuthProvider` 增加 OAuth 并发刷新去重（Kimi 含写回前 CAS）。

### 验证

- 类型检查、666 项测试、生产编译及 VSIX 打包通过。

## [0.7.27] - 2026-12-30

### Fixed

- **修复双 Agent 审查发现的 `DeepseekLocalParser` 全部 High 与 Medium 问题**（`src/services/localUsageService.ts`、`src/providers/deepseek/localParser.ts`、`test/deepseekLocalParser.test.ts`、`docs/INDEX.md`）：
  - **共享快照版本升级**：将 `deepseek` 缓存版本升至 `'local-usage-v7'`（`autodl` 保持 `'local-usage-v6'`），避免升级后命中缺少 `~/.dsh/sessions` 的旧快照。
  - **精确多帧 zstd 解码与安全上限**：改用 `zlib.zstdDecompressSync(..., { info: true, maxOutputLength })` 并按 `engine.bytesWritten` 精确推进，彻底避免半截尾帧 magic 丢失与偶发 magic 碰撞丢帧，同时限制单帧解压上限（16 MiB）和单次读取上限（64 MiB）。
  - **截断/重写检测与冷文件保留天数**：增加 `existing.size <= stat.size` 与 `LocalUsageService.jsonlCheckpoint()` 前缀校验；冷文件跳过缓存绑定 `coldRetentionDays`，调大保留天数后自动重扫。
  - **严格字段校验与去重作用域**：`json.seq` 回退 ID 绑定会话目录且校验 `Number.isFinite`；`json.time` 缺失/非法直接跳过；`toInt` 改为严格数字解析；`isOfficialDeepseekDshSource` 校验 `typeof === 'string'`。
  - **规范与测试**：两个新文件转为纯 CRLF，补充 `docs/INDEX.md` 映射，并增加零 token、非法时间戳、`seq` 跨文件防碰撞、2 字节半截尾帧重试与截断重置测试。

### 验证

- 类型检查、664 项测试、生产编译及 VSIX 打包通过。

## [0.7.26] - 2026-12-30

### Added

- **新增 DeepSeek Harness（`~/.dsh/sessions`）官方本地用量统计**（`src/providers/deepseek/localParser.ts`、`src/providers/deepseek/index.ts`、`test/deepseekLocalParser.test.ts`）：
  - 新增 `DeepseekLocalParser` 解析 `~/.dsh/sessions/**/session.v4.jsonl.zstd` 多帧 zstd 会话日志（使用 Node 内置 `zlib.zstdDecompressSync`，零新增依赖，支持增量追加读取与 `messageId` 去重）。
  - 严格仅统计官方账号来源（`deepseek` / `deepseek-account` / `deepseek-official`），自动排除本地 `llama` 模型（如 `local-deepseek-v4.1-flash`），并与原有 `ClaudeLocalParser('deepseek')` 合并。

### 验证

- 类型检查、664 项测试、生产编译及 VSIX 打包通过。

## [0.7.25] - 2026-12-30

### Fixed

- **修复 Kimi `1M` 月度曲线双 Agent 审查问题**（`src/calc.ts`、`src/presenters/dashboard.ts`、`test/kimiApi.test.ts`、`test/apiHistoryService.test.ts`）：
  - `resolveKimiMonthlyRange()` 改为遍历 `[monthlyResetAt, monthlyCodeResetAt]` 候选列表，修复 `monthlyResetAt === 0` 时短路跳过有效 `monthlyCodeResetAt` 的问题；并使用自然月扣减（含月末日期钳制）精准支持 28/29/30/31 天计费周期。
  - `DashboardPanel` 提取共享 helper `buildCurveOptions()` 消除重复代码，并将 `1M` 模式的 `densifyCostCurveSeries` `maxGapMs` 放宽至 `60 min`，避免 22 min 桶宽触发点数翻倍。
  - 补充 `monthlyResetAt: 0` 回退、月末钳制（3.31 → 2.28）及 `apiMonthlyPct` JSONL 持久化往返测试。

### 验证

- 类型检查、661 项测试、生产编译及 VSIX 打包通过。

## [0.7.24] - 2026-12-30

### Added

- **Kimi 无周数据时 Cost Curve 的 7D 曲线改为月度曲线（`1M`）并估算月度总费用**（`src/types.ts`、`src/i18n.ts`、`src/calc.ts`、`src/services/scheduler.ts`、`src/services/historyService.ts`、`src/presenters/dashboard.ts`、`test/kimiApi.test.ts`、`test/historyService.test.ts`）：
  - 新增 `usesKimiMonthlyCurve()` 与 `resolveKimiMonthlyRange()`：当 Kimi 返回 `has7dLimit === false` 且存在月度用量时，按 `[monthlyResetAt - 30d, monthlyResetAt]`（缺省回退自然月）构建 `1M` 曲线选项（12 个 30 天周期），标题与坐标轴自动切换为 `1M` 紧凑日期刻度。
  - `EstHistoryEntry` 新增可选 `apiMonthlyPct`，`Scheduler` 在拉取到官方月度百分比时同步落盘，`buildOfficialUsageCurve()` 支持 `useMonthly` 读取月使用率绘制右轴橙色曲线。
  - 月使用率 `>= 2%` 时，标题自动显示估算月度总费用（例如 `1M (¥12.10/¥605)`）；低于 `2%` 时保持原样。

### 验证

- 类型检查、660 项测试、生产编译及 VSIX 打包通过。

## [0.7.23] - 2026-12-29

### Fixed

- **修复双 Agent 审查发现的 GLM 滚动窗口回归与配额缓存过期失效 Bug**：
  - **配额缓存重置失效**（`src/calc.ts`、`src/providers/gemini/api.ts`、`src/providers/claude/api.ts`）：新增 `hasExpiredQuotaReset()`，当缓存快照中任意活跃窗口的 `resetAt` 已过期（`0 < resetAt <= now`）时立即失效重拉，彻底消除窗口刚重置后多窗口交替返回旧窗口百分比（如 `13.27%`）的问题。
  - **GLM 滚动 5h 曲线回归**（`src/services/historyService.ts`、`src/presenters/dashboard.ts`）：`buildOfficialUsageCurve()` 新增可选参数 `matchWindowStart = true`，对 `glm` 滚动 5h 窗口传 `false`，避免丢弃超过 60s 的历史官方点。
  - **测试与换行规范**（`test/historyService.test.ts`）：统一 CRLF 换行，将 `5h` 过滤用例归位到 `buildOfficialUsageCurve` 并补充滚动窗口、`±60s` 边界与 `hasExpiredQuotaReset()` 测试。

### 验证

- 类型检查、658 项测试、生产编译及 VSIX 打包通过。

## [0.7.22] - 2026-12-29

### Fixed

- **修复 5H 官方使用率曲线起始值异常跳变的问题**（`src/services/historyService.ts`、`test/historyService.test.ts`）：
  - `buildOfficialUsageCurve()` 在 `5h` 窗口下按 `windowStartMs` 过滤掉刚过重置点时混入的上一周期缓存快照（如 `20:27:30` / `20:28:30` 仍携带 `winStart=15:26:45` 的 `13.27%`），使新窗口曲线干净地从 `0%` 开始并正确自动缩放右轴。

### 验证

- 类型检查、657 项测试、生产编译及 VSIX 打包通过。

## [0.7.21] - 2026-12-29

### Changed

- **紧凑化窗口估算总额显示格式**（`src/calc.ts`、`test/gemini.test.ts`）：去掉斜杠前后空格，由 `($13.90 / $130)` 调整为 `($13.90/$130)`。

### 验证

- 类型检查、656 项测试、生产编译及 VSIX 打包通过。

## [0.7.20] - 2026-12-29

### Fixed

- **修复 Cost Curve 标题估算总额的两项 Medium 审查问题**（`src/presenters/dashboard.ts`、`test/gemini.test.ts`）：
  - `sendCostCurve()` 同步增加 `hasQuotaData(state)` 与 `has5hLimit`/`has7dLimit` 守卫，与进度条启用条件保持一致。
  - 提前重置后仅使用最后一个重置点之后的官方 API 快照计算 `titleOfficialPct`，避免用重置前高百分比除重置后小金额；当前活跃窗口无历史 API 点且未发生重置时回退使用实时 `windowPct`/`weeklyPct`。
  - 补充边界测试（`usedPct === 2`、`NaN`/`Infinity`、负数、尾部 `null`、空数组、`compact` 非空标签）。

### 验证

- 类型检查、656 项测试、生产编译及 VSIX 打包通过。

## [0.7.19] - 2026-12-29

### Added

- **Cost Curve 5H / 7D 标题显示估算可用总金额（覆盖所有非纯 API 供应商）**（`src/calc.ts`、`src/presenters/dashboard.ts`、`test/gemini.test.ts`）：
  - `formatCostCurveTitle()` 支持可选 `officialPct` 参数，使用内联自包含计算（兼容 `esbuild` 生产序列化），在非 `compact` 模式下显示为 `5H ($13.90 / $130)` / `7D (¥70.00 / ¥1200)`。
  - 低于 `2%`、金额为 `0`、无官方百分比或 DeepSeek / AutoDL（`compact: true`）保持原有显示不变。

### 验证

- 类型检查、656 项测试、生产编译及 VSIX 打包通过。

## [0.7.18] - 2026-12-29

### Added

- **Dashboard 5H / 7D 窗口估算可用总金额显示**（`src/calc.ts`、`src/presenters/dashboard.ts`、`test/gemini.test.ts`）：
  - 新增 `estimateWindowBudget()` 与 `formatWindowCostWithBudget()`：根据当前窗口已用金额和官方使用率估算总可用金额，采用最近邻取整（`Math.round`），显示格式如 `($13.90 / $130)`。
  - 使用率低于 `2%`、金额为 `0` 或纯 API 供应商（DeepSeek、AutoDL）时不估算，保持原有金额显示。

### 验证

- 类型检查、655 项测试、生产编译及 VSIX 打包通过。

## [0.7.17] - 2026-12-29

### Fixed

- **修复双 Agent 审查发现的全部 High 与 Medium 问题**：
  - **`ApiHistoryService` 并发串行化与原子写入加固**（`src/services/apiHistoryService.ts`、`src/services/scheduler.ts`）：新增进程内写队列与随机临时文件后缀，Windows `rename` 遇 `EPERM`/`EBUSY` 重试 3 次并记录异常；移除 5s short tick 的无必要全量写盘，仅在官方 API tick 及退出时持久化。
  - **`windowAnchors` 多窗口防回退**（`src/services/cacheService.ts`）：`writeWindowAnchors()` 写入前先读取同 `providerId` 且同周（±60s）的磁盘锚点，保留更大的 `window7dStartMs`，避免旧窗口覆盖新重置起点。
  - **Gemini 仅 5h 模式 Dashboard 重置预告可见性**（`src/presenters/dashboard.ts`）：将 `<a id="codex-reset">` 移出 `#row-7d`，避免 `has7dLimit === false` 时连带隐藏。
  - **7d 跳变曲线防过冲与图例防闪烁**（`src/presenters/dashboard.ts`）：有重置跳变时成本曲线与官方使用率曲线使用 `tension: 0`；切换窗口清空 `usageDataset` 时同步隐藏图例；`curveWindow7dStart` 增加 `window7dResetAtMs > now` 过期守卫。
  - **重置点检测与分段去重加固**（`src/calc.ts`、`src/services/historyService.ts`）：`collectWeeklyResetTimestamps()` 限定为 `codex`/`gemini` 并过滤单点回弹抖动；`buildCostCurve()` 对 `activeResets` 按 60s 去重并避免起点 `(startMs, 0)` 重复输出。
  - **测试补充**（`test/apiHistoryService.test.ts`、`test/codexReset.test.ts`）：覆盖并发写盘串行化、重置检测防抖动及多窗口锚点合并。

### 验证

- 类型检查、654 项测试、生产编译及 VSIX 打包通过。

## [0.7.16] - 2026-12-29

### Added

- **7 天成本曲线在提前重置点垂直跳变归零，保留重置前完整花费与百分比**（`src/calc.ts`、`src/services/historyService.ts`、`src/presenters/dashboard.ts`、`test/historyService.test.ts`）：
  - 新增 `collectWeeklyResetTimestamps()` 从 `windowAnchors` 与 `estHistory` 官方 API 快照中收集并去重周内提前重置时刻。
  - `buildCostCurve()` 支持 `resetTimestamps` 分段累计，在每个重置点插入 `(reset, prevCum) -> (reset, 0)` 垂直跳变，重置前后的实际花费与右轴官方百分比均正常展示。
  - 非纯 API 供应商的 7d 曲线下拉范围保持完整 7 天周期，进度条 `cost7d` 仍按重置后起点统计。

### 验证

- 类型检查、652 项测试、生产编译及 VSIX 打包通过。

## [0.7.15] - 2026-12-29

### Fixed

- **官方 API 使用率历史支持多窗口合并去重与原子写入**（`src/services/apiHistoryService.ts`、`test/apiHistoryService.test.ts`）：
  - 新增 `mergeApiHistoryEntries()`，`persistIfEnabled()` 在落盘前先读取磁盘记录并与内存记录按 `timestamp + source` 去重合并、按时间升序排列并裁剪到 `apiHistoryMaxEntries`。
  - `writeToDisk()` 改为先写临时文件再 `rename` 原子替换，防止多 VS Code 窗口并发写盘产生半写文件或相互覆盖丢点。

### 验证

- 类型检查、651 项测试、生产编译及 VSIX 打包通过。

## [0.7.14] - 2026-12-29

### Changed

- **成本曲线图右轴官方使用率百分比改为自动缩放**（`src/presenters/dashboard.ts`）：
  - 移除 `usageY` 轴固定的 `min: 0, max: 100`，改为与左轴金额一致的 `beginAtZero: true` 自动缩放，并将刻度格式化为最多 2 位小数（如 `6.75%`），便于观察使用率与累计金额的变化趋势。

### 验证

- 类型检查、649 项测试、生产编译及 VSIX 打包通过。

## [0.7.13] - 2026-12-29

### Fixed

- **修复重启/重载 VS Code 后提前重置窗口锚点丢失的问题**（`src/extension.ts`）：
  - 在 `ensureRuntime()` 启动阶段加载 `cache.readWindowAnchors(id)` 并派发 `WINDOW_ANCHORS_SET`，避免重启后内存中的 `windowAnchors` 为空导致 `codexWeeklyStart()` 将提前重置起点退回 `weeklyResetAt - 7d` 并覆盖磁盘文件。

### 验证

- 类型检查、649 项测试、生产编译及 VSIX 打包通过。

## [0.7.12] - 2026-12-29

### Changed

- **默认启用官方 API 使用率历史持久化并及时落盘**（`src/config.ts`、`src/services/scheduler.ts`、`src/extension.ts`、`package.json`）：
  - 将 `aiStatusHub.apiHistoryPersistOnExit` 默认值改为 `true`。
  - `Scheduler` 在每次拉取到新的官方 API 快照并写入 `estHistory` 后异步调用 `apiHistoryService.persistIfEnabled()` 及时落盘，避免异常关闭或重启 VS Code 后右轴官方使用率曲线丢失历史点。

### 验证

- 类型检查、649 项测试、生产编译及 VSIX 打包通过。

## [0.7.11] - 2026-12-29

### Added

- **Antigravity（Gemini）提前重置后重算周累计金额**（`src/calc.ts`、`src/services/scheduler.ts`、`test/gemini.test.ts`）：
  - 复用 `codexWeeklyStart()` 与 `isCodexWeeklyReset()` 逻辑，Gemini 在同一周周期内检测到官方周使用率提前重置时，将 `window7dStartMs` 推进并持久化，后续本地 7d 累计金额与 Token 从提前重置时刻重新统计。
- **非纯 API 供应商成本曲线图新增右轴官方使用率百分比曲线**（`src/services/historyService.ts`、`src/presenters/dashboard.ts`、`src/i18n.ts`、`test/historyService.test.ts`）：
  - 新增 `HistoryService.buildOfficialUsageCurve()`，基于已记录的官方 API 快照（`estHistory` 中 `source === 'api'`）生成百分比序列。
  - 在成本曲线图的右轴（`usageY`，0–100%）以橙色曲线（`#ff9800`）叠加绘制官方使用率，DeepSeek、AutoDL 等纯 API 供应商保持原样不变。

### 验证

- 类型检查、649 项测试、生产编译及 VSIX 打包通过。

## [0.7.10] - 2026-12-29

### Added

- **新增 Antigravity（Gemini）AIHOT 重置消息预告**（`src/calc.ts`、`src/providers/codex/reset.ts`、`src/providers/gemini/reset.ts`、`src/extension.ts`、`src/presenters/statusBar.ts`、`src/presenters/dashboard.ts`、`test/codexReset.test.ts`）：
  - 提取复用 `parseAihotReset()` / `fetchAihotReset()`，新增 `parseAntigravityReset()` 与 `watchAntigravityReset()` 轮询 `https://aihot.news/antigravity-reset`。
  - Gemini 启用期间在状态栏悬停 tooltip（兼容有 7d 窗口与仅 5h 窗口）及 Dashboard 展示与 Codex 一致的提前重置预告链接；暂停或停用时自动停止轮询并清除。

### 验证

- 类型检查、647 项测试、生产编译及 VSIX 打包通过。

## [0.7.9] - 2026-12-29

### Fixed

- **Kimi 无周额度时状态栏用月额度代替周额度显示**（`src/calc.ts`、`src/presenters/statusBar.ts`、`test/kimiApi.test.ts`）：
  - 当 Kimi 返回 `has7dLimit === false` 且存在 `monthlyUsedPct`（或回退 `monthlyCodeUsedPct`）时，状态栏在原周额度槽位显示月额度（例如 `🌘 Kimi:42.00% | 5️⃣ 30.00%`），并同步用于状态栏预警颜色与更新动画的变化检测；月额度也缺失时仍保持仅显示 5 小时额度。

### 验证

- 类型检查、645 项测试、生产编译及 VSIX 打包通过。

## [0.7.8] - 2026-12-28

### Fixed

- **修复第三轮端到端与性能深度审计发现的全部 4 项 High、4 项 Medium 与 4 项 Low 问题**：
  - **窗口锚点归零修复**（`src/calc.ts`、`src/services/scheduler.ts`、`src/services/localUsageService.ts`、`src/presenters/dashboard.ts`）：新增 `resolveLocalWindowStart()` 统一钳制 5H/7D 本地统计窗口起点，修复 `agy` 占位 `reset_time`（`0`）与 24h 日配额（`resetAt - now > 5h`）导致本地 5H/7D 统计归零的问题。
  - **目录剪枝与 FSWatcher 防震荡**（`src/providers/gemini/localParser.ts`、`src/services/localUsageService.ts`）：`GeminiLocalParser` 按层级严格剪枝（`maxDepth = 3`，仅遍历 `brain/<convId>/.system_generated/logs` 与 `tmp/<projectHash>/chats`，跳过 `steps/*`、`scratch/*` 及 artifacts）；`createFileIndex` 忽略无关子目录的 `rename` 事件，防止活跃对话期间每 5 秒全树重扫；提前跳过 `mtimeMs < retentionStart` 的超期冷文件。
  - **登录闭环与并发合并**（`src/providers/gemini/agyCli.ts`、`src/providers/gemini/auth.ts`、`src/providers/gemini/api.ts`、`src/providers/gemini/index.ts`）：`AgyCliRunner` 增加 in-flight Promise 并发合并且保留已验证可执行路径缓存；`startLoginFlow` 加 `loginInFlight` 防重入锁；`startAgyCliLoginFlow` 监听 `onDidCloseTerminal` 及时中止轮询；`agy` 未登录且本地存在有效 OAuth 凭据时允许回退。
  - **3p 独立池与跨重置归零**（`src/providers/gemini/agyCli.ts`、`src/calc.ts`、`src/presenters/statusBar.ts`、`src/presenters/dashboard.ts`）：仅返回 `3p` 桶时不再冒充 Gemini 主配额；新增 `resolveThirdPartyPct()` 在跨过重置时间后自动归零；识别退出码 0 但 stdout 输出未登录文本的场景为 `authFailed: true`。
  - **测试隔离与文档同步**（`test/gemini.test.ts`、`test/mocks/vscode.ts`、`docs/`）：为非 `agy` 测试注入 `noAgyCli` mock 彻底消除本机装有 `agy` 时的测试失败/超时；所有测试改用相对 `Date.now()` 替换硬编码绝对日期；复位 `ConfigService` 单例状态；修正 `v2-local-estimation-design.md` 标准子标题锚点并同步 Phase 2 / Dashboard 文档。

### 验证

- 类型检查、644 项测试、生产编译及 VSIX 打包通过。

## [0.7.7] - 2026-12-28

### Fixed

- **修复第二轮复查发现的 5 项 Medium 与 5 项 Low 问题**：
  - `src/presenters/statusBar.ts`：三处 `formatProviderStatus()` 改用 `refreshIntervalSecondsFor(providerId)`，使 Gemini 状态栏过期阈值与默认 120s 轮询一致。
  - `src/presenters/dashboard.ts`：`cacheTtlSeconds` 改用 `refreshIntervalSecondsFor(state.activeProvider)`，Gemini 默认显示 `Cache TTL: 2m`。
  - `src/providers/gemini/http.ts`：代理 `CONNECT` 后若信号刚好 abort 先销毁 `socket`；`NO_PROXY` 剥离端口时兼容裸 IPv6（如 `::1`）。
  - `src/providers/gemini/auth.ts`：回调结束改用 `closeIdleConnections()` 避免截断浏览器 HTML 响应；`resolveToken()` 在无其他凭据时保留 `'expired'` 状态。
  - `src/providers/gemini/localParser.ts`：增量追加 `lineCount` 改为 `baseLine + result.lineCount`，正确计入被跳过的超大行。
  - `src/providers/gemini/agyCli.ts`：`ENOENT` 异常时同步设置 `negativeCacheUntil`。
  - `package.json`、`docs/v2-provider-abstraction.md` & `test/gemini.test.ts`：同步文档中的 2 分钟缓存与 11 个模型定价键说明、补充 `refreshIntervalSeconds` 描述及默认单价一致性断言。

### 验证

- 类型检查、644 项测试、生产编译及 VSIX 打包通过。

## [0.7.6] - 2026-12-28

### Changed

- **Gemini 默认 CLI 额度查询频率从 5 分钟改为 2 分钟**（`src/config.ts`、`src/services/scheduler.ts`、`src/providers/gemini/api.ts`）
  - 未显式设置 `aiStatusHub.refreshIntervalSeconds` 时，Gemini 默认每 120 秒拉取一次 `agy usage --json`，并将内存缓存 TTL 同步缩短为 2 分钟；其他模型仍保持 5 分钟默认间隔。

### Fixed

- **修复双 Agent 代码审查发现的 High / Medium / Low 问题**：
  - `src/presenters/statusBar.ts`：`buildTooltip()` 补齐 `'gemini'` 错误展示；`thirdParty*ResetAt` 增加 `> 0` 校验。
  - `src/presenters/dashboard.ts`：`thirdParty*ResetAt` 增加 `> 0` 校验；隐藏 `row-third-party-*` 时重置旧文本与进度条宽度。
  - `package.json`：补齐 `gemini4Neon`、`gemini4Carbon`、`gemini4Hydrogen`、`geminiHelium` 共 16 项定价配置键，并更新 `aiStatusHub.currency` 描述。
  - `src/providers/gemini/auth.ts`：`agy login` 改用 `shellPath` + `shellArgs` 避免跨平台与注入问题；过期且无法刷新的 OAuth token 返回 `undefined` 以允许回退；`state` 改用 `timingSafeEqual`；回调页加 `Connection: close` 并调用 `closeAllConnections`；`!this.secrets` 不再静默返回成功；终端标题接入 i18n；读文件日志仅输出 error code。
  - `src/providers/claude/pricing.ts`：`getPricing` 为各模型家族传入 `defaults` 避免被 `ConfigService` 兜底价覆盖，并补充 `mythos` 映射。
  - `src/providers/gemini/agyCli.ts`：`3p`/`gemini` 分类正则兼容 `[\s_./:-]` 分隔符；负缓存增加 60 秒 TTL。
  - `src/providers/gemini/localParser.ts`：增量追加 `fallbackId` 改用真实 `lineCount`；`dispose()` 清理 `fileStates`。
  - `src/providers/gemini/http.ts` & `api.ts`：`signal.aborted` 提前 reject；代理 `CONNECT` 加超时；响应体限 4 MiB；`NO_PROXY` 兼容端口；`parseResetMs` 过滤占位时间；403 鉴权类 reason 标记 `authFailed: true`。
  - `docs/CODING_STANDARDS.md` & `test/gemini.test.ts`：补充磁盘只读探测例外说明、修正过时测试描述并新增定价键/间隔/回退/分隔符回归测试。

### 验证

- 类型检查、644 项测试、生产编译及 VSIX 打包通过。

## [0.7.5] - 2026-12-28

### Added

- **新增 Antigravity Claude/GPT（`3p`）官方配额进度条**（`src/providers/gemini/agyCli.ts`、`src/providers/base/types.ts`、`src/types.ts`、`src/presenters/dashboard.ts`、`src/presenters/statusBar.ts`、`src/i18n.ts`、`test/gemini.test.ts`）
  - `parseAgyUsageOutput` 同时解析 `3p`（Claude/GPT）组的 5H 和 7D 剩余比例及重置时间。
  - 在 Gemini 仪表盘 `CURRENT USAGE` 及状态栏悬停气泡中新增 `Claude/GPT · 5H` 与 `Claude/GPT · 7D` 进度条（含 75%/90% 颜色预警与重置时间）。

### 验证

- 类型检查、642 项测试、生产编译及 VSIX 打包通过。

## [0.7.4] - 2026-12-28

### Added

- **Gemini 本地用量统计覆盖 Antigravity 三端会话**（`src/providers/gemini/localParser.ts`、`src/providers/gemini/pricing.ts`、`src/calc.ts`、`src/providers/registry.ts`、`test/gemini.test.ts`）
  - 扫描 `~/.gemini/{antigravity,antigravity-cli,antigravity-ide}/brain/<id>/.system_generated/logs/transcript.jsonl`，同时保留兼容 Gemini CLI `tmp/*/chats/session-*.json(l)`。
  - 新增 `parseAntigravityTranscriptRecord`，直接将 `input_tokens` 记为未缓存输入（不扣除 `cache_read_tokens`），使用 `agy:<conversationId>#<step_index>` 跨端去重，并支持流式增量追加读取。
  - 补充 `gemini-4-neon`、`gemini-4-carbon`、`gemini-4-hydrogen`、`gemini-helium` 定价键；Antigravity 会话中使用的 Claude 模型自动复用 `ClaudePricingProvider` 官方美元费率。

### 验证

- 类型检查、642 项测试、生产编译及 VSIX 打包通过。

## [0.7.3] - 2026-12-28

### Added

- **支持通过 Antigravity CLI (`agy usage --json`) 获取 Gemini 官方配额**（`src/providers/gemini/agyCli.ts`、`auth.ts`、`api.ts`、`index.ts`、`src/i18n.ts`、`test/gemini.test.ts`）
  - 自动探测本机 `agy` 可执行文件（`%LOCALAPPDATA%\agy\bin\agy.exe`、`~/.local/bin/agy` 及 `PATH`），通过 `execFile`（无 shell、Windows 隐藏窗口）安全执行 `agy usage --json` 获取 5 小时与每周精确剩余比例及重置时间。
  - 优先提取 Gemini 分组桶（自动过滤 `3p` 第三方桶与 `1970-01-01` 占位重置时间），保留 5 分钟内存缓存；未登录时点击仪表盘登录按钮可直接拉起终端执行 `agy login`。未安装 `agy` 时向下兼容浏览器 OAuth 流程。

### 验证

- 类型检查、641 项测试、生产编译及 VSIX 打包通过。

## [0.7.2] - 2026-12-28

### Fixed

- **优化 Gemini `retrieveUserQuota` HTTP 403 处理与回退**（`src/providers/gemini/api.ts`、`src/i18n.ts`、`test/gemini.test.ts`）
  - 升级 `User-Agent` 至 `GeminiCLI/0.25.0`，并在环境变量 `GOOGLE_CLOUD_PROJECT` 触发 403 时自动回退至 `loadCodeAssist` 返回的托管项目重试。
  - 区分 HTTP 401（认证失效）与 HTTP 403（权限/账号资格/地区受限），不再将 403 误标为需重新登录；提取 Google RPC 安全错误码（如 `PERMISSION_DENIED`、`VALIDATION_REQUIRED`、`SERVICE_DISABLED`）并在输出频道记录 `loadCodeAssist` 项目与层级状态，便于直接定位原因。

### 验证

- 类型检查、639 项测试、生产编译及 VSIX 打包通过。

## [0.7.1] - 2026-12-28

### Fixed

- **修复 Gemini 网页登录后换取令牌或查询配额报错问题**（`src/providers/gemini/http.ts`、`src/providers/gemini/auth.ts`、`src/providers/gemini/api.ts`、`src/i18n.ts`、`test/gemini.test.ts`）
  - 新增零依赖 HTTPS 代理隧道支持（自动读取 VS Code `http.proxy` 及环境变量 `HTTPS_PROXY` / `HTTP_PROXY`，遵守 `NO_PROXY` 且强制 TLS 校验），解决代理环境下浏览器可完成 Google 登录但插件后台无法访问 `oauth2.googleapis.com` 和 `cloudcode-pa.googleapis.com` 的问题。
  - 修复 OAuth 回调时序：先完成 `oauth2.googleapis.com/token` 令牌交换与 `SecretStorage` 持久化，再向浏览器返回成功页或具体失败原因，避免网页误报成功而 VS Code 报错。
  - `GeminiApiProvider` 在 `loadCodeAssist` 未返回 `cloudaicompanionProject` 时自动尝试 `onboardUser` 兜底，并在 `AI Status Hub` 输出频道记录无敏感信息的阶段与错误码诊断日志。

### 验证

- 类型检查、637 项测试、生产编译及 VSIX 打包通过。

## [0.6.103] - 2026-12-28

### Changed

- **Gemini 改用浏览器 Google OAuth 网页登录**（`src/providers/gemini/auth.ts`、`src/i18n.ts`、`test/gemini.test.ts`）
  - 点击仪表盘登录按钮直接打开浏览器完成 Google OAuth 2.0（PKCE + 本地回环回调 + state 校验）授权，无需安装或运行 Gemini CLI。
  - 授权凭据安全保存在 VS Code `SecretStorage`（`aiStatusHub.gemini.oauthCredentials`），支持过期前通过 `refresh_token` 自动续期，退出登录时仅清除插件私有凭据；仍兼容读取本机 `~/.gemini/oauth_creds.json` 与 `GEMINI_API_KEY`。

### 验证

- 类型检查、634 项测试、生产编译及 VSIX 打包通过。

## [0.6.102] - 2026-12-28

### Added

- **Gemini CLI 用量检测支持**（`src/providers/gemini/`、`src/providers/registry.ts`、`src/calc.ts`、`src/config.ts`、`src/presenters/statusBar.ts`、`src/presenters/dashboard.ts`、`src/i18n.ts`、`package.json`）
  - 新增 `GeminiAuthProvider`，读取 `~/.gemini/oauth_creds.json`（支持 `GEMINI_CLI_HOME` / `GEMINI_DATA_DIR`）并回退 `GEMINI_API_KEY` / `GOOGLE_API_KEY`，支持终端引导 `gemini` CLI 登录。
  - 新增 `GeminiApiProvider`，通过 Google Cloud Code Assist (`loadCodeAssist` + `retrieveUserQuota`) 查询 OAuth 官方配额百分比与重置时间，支持 5 分钟内存缓存和手动刷新清缓存。
  - 新增 `GeminiLocalParser`，兼容 `~/.gemini/tmp/*/chats/session-*.jsonl`（流式增量追加）与旧版 `session-*.json` 会话日志，自动扣除缓存避免重复计入输入，合并思考/工具 token 至输出并遵循 `dataRetentionDays`。
  - 新增 `GeminiPricingProvider` 及 `aiStatusHub.pricing.gemini.models.*` USD 定价配置（覆盖 Gemini 3 / 3.1 Pro、3 Flash、2.5 Pro/Flash/Flash-Lite、2.0 Flash/Flash-Lite），注册状态栏勾选与仪表盘展示及中英双语提示。

### 验证

- 类型检查、631 项测试、生产编译及 VSIX 打包通过。

## [0.6.101] - 2026-12-26

### Fixed

- Codex 缺少校准时保留已知额度，按时长识别本地周和 5 小时窗口，避免误把费用当百分比。纯本地更新不改变官方请求时间（src/calc.ts、src/services/scheduler.ts、src/store.ts、src/types.ts）。
- 过滤第三方和无效额度快照及周重置样本。可通过 codexLog.thirdPartyModels 排除指定 GPT 别名（src/providers/codex/localParser.ts、src/services/localUsageService.ts、src/config.ts）。
- Codex 会话中的 Kimi 用量按 Kimi 人民币价格折算为美元。pricing.codex.cnyPerUsd 默认为 7，可调整（src/providers/codex/pricing.ts、package.json）。

### 验证

- 类型检查、616 项测试、生产编译及 VSIX 打包通过。本机日志回放保留了 8 条 K3.2 Flash 明细。

## [0.6.100] - 2026-12-25

### Fixed

- Codex 官方额度本地估算（5 小时和周校准、短周期估算）改用官方模型口径成本（`officialCost5h`、`officialCostThisCycle`），不再混入 Kimi（如 k3.2-flash、kimi-for-coding）等第三方模型成本；第三方模型条目仍保留在本地明细和模型分布中（`src/calc.ts`、`src/services/localUsageService.ts`、`src/services/scheduler.ts`）。
- Codex 本地解析器忽略 `rate_limits` 窗口为空的快照（第三方后端常返回 `primary: null, secondary: null`），避免其时间戳较新而覆盖官方真实额度快照（`src/providers/codex/localParser.ts`）。

### 验证

- 类型检查、609 项测试、生产编译及 VSIX 打包通过。

## [0.6.99] - 2026-12-24

### Added

- 支持 Kimi K3.2 Flash 日志识别、费用估算及独立价格设置（src/calc.ts、src/providers/kimi/pricing.ts、package.json）。

### Fixed

- Kimi 月度套餐未返回版本号和周限额时，忽略旧 usage 字段，避免状态栏和仪表盘误报周额度。保留旧套餐的周额度和本地七日统计（src/calc.ts）。

### 验证

- 实际额度接口、类型检查、603 项测试、生产编译及 VSIX 打包通过。

## [0.6.98] - 2026-12-22

### Fixed

- Codex 使用重置卡或系统提前重置后，从最近一次检测到重置的时间累计七日请求、Token 和费用。仪表盘和状态栏共用起点，保留官方下次重置时间（`src/calc.ts`、`src/providers/codex/localParser.ts`、`src/services/scheduler.ts`、`src/services/localUsageService.ts`）。

### 验证

- 类型检查、600 项测试、生产编译及 VSIX 打包通过。

## [0.6.97] - 2026-12-19

### Added

- Codex 状态栏气泡在周额度重置时间下显示 AIHOT 提前重置预告。与仪表盘共享刷新，关闭仪表盘后仍可查看（`src/presenters/statusBar.ts`、`src/providers/codex/reset.ts`）。

### 验证

- 类型检查、596 项测试、生产编译及 VSIX 打包通过。

## [0.6.96] - 2026-12-19

### Added

- Codex 仪表盘在周额度 Reset 下显示 AIHOT 预计提前重置时段，可点击查看来源。按本地时间显示，到期自动隐藏，不影响官方额度（`src/providers/codex/reset.ts`、`src/presenters/dashboard.ts`）。

### 验证

- 类型检查、595 项测试、生产编译及 VSIX 打包通过。

## [0.6.95] - 2026-12-19

### Fixed

- 补扫 `d--code-Git-wz-wzopt-ds41`，修复 AutoDL Flash-1214 请求被归入 DeepSeek 官网的问题。两家均重新生成本地用量快照，官网别名请求保持原归属。

### 验证

- 类型检查、593 项测试、生产编译及 `bin/ai-status-hub-0.6.95.vsix` 打包通过。
- 用实际日志验证，首次扫描与再次扫描均识别出新项目中的 43 笔 AutoDL 请求，DeepSeek 官网未重复计入。

## [0.6.94] - 2026-12-17

### Fixed

- 隔离旧版 VS Code 扩展窗口持续刷新的 AutoDL 和 DeepSeek 共享快照，修复 Flash 1214 用量显示为零或归入官方渠道的问题。

### 验证

- 类型检查、592 项测试、生产编译及 `bin/ai-status-hub-0.6.94.vsix` 打包通过。
- 用旧快照副本和实际日志验证，首次扫描和再次读取缓存的用量一致。

## [0.6.93] - 2026-12-17

### Fixed

- 修复混用渠道项目中 AutoDL 的 DeepSeek-V4.1-Flash-1214 请求被计入官方 DeepSeek 的问题，兼容 `[1m]` 后缀及旧版 1017。

### 验证

- 类型检查、591 项测试、生产编译及 `bin/ai-status-hub-0.6.93.vsix` 打包通过。

## [0.6.92] - 2026-12-14

### Fixed

- 修复 GPT-6.2 Astra/Sol、6.1 Terra、5.6 Terra/Luna 套用旧价或通用价格的问题，支持带日期的 GPT-6.3 简称。
- GPT-5.6 Sol 更新标准价，按 UTC 估算 2026-08-21 至 11-21 促销价，分别缓存跨期价格。
- 新增 Claude Fable/Mythos 5.2 和 GLM-5.4 独立费率。

### 验证

- 类型检查、590 项测试、生产编译及 `bin/ai-status-hub-0.6.92.vsix` 打包通过。

## [0.6.91] - 2026-12-14

### Changed

- 移除 AutoDL 当前用量卡片中 1D/7D 金额旁的账单链接，保留 🌏 连接按钮和状态栏提示中的账单链接。

### 验证

- 类型检查、581 项测试、生产编译及 `bin/ai-status-hub-0.6.91.vsix` 打包通过。

## [0.6.90] - 2026-12-14

### Added

- Codex 新增 GPT-6.3 Astra 的模型识别和独立费率配置，支持简称 `gpt-6.3` 和带日期的 Astra 快照。

### 验证

- 类型检查、581 项测试、生产编译及 `bin/ai-status-hub-0.6.90.vsix` 打包通过。

## [0.6.89] - 2026-12-08

### Changed

- AutoDL 仪表盘的 🌏 按钮与详细用量中未选中的 7D 按钮共用背景样式。

### 验证

- 类型检查、580 项测试、生产编译及 `bin/ai-status-hub-0.6.89.vsix` 打包通过。

## [0.6.88] - 2026-12-08

### Changed

- AutoDL 仪表盘用 🌏 表示账单连接，保留悬停提示及无障碍名称。
- AutoDL 状态栏悬停将费用和链接分行，缩窄气泡内容以减轻窗口边缘的偏移。

### 验证

- 类型检查、580 项测试、生产编译及 `bin/ai-status-hub-0.6.88.vsix` 打包通过。

## [0.6.87] - 2026-12-08

### Fixed

- 跳过 AutoDL 流式日志中的临时输入估算，再按请求 ID 对最终用量去重。升级 AutoDL 共享快照键，修正已缓存的高估金额。

### 验证

- 类型检查、580 项测试、生产编译及 `bin/ai-status-hub-0.6.87.vsix` 打包通过。对 130 条实际日志重新计费，1D 本地估算从 ¥38.52 降至 ¥1.28。

## [0.6.86] - 2026-12-08

### Fixed

- 修复 `d--code-Git-rea2` 混合会话的 AutoDL 用量归属。按请求模型与响应模型识别 AutoDL，官网别名及 CCS 别名仍归 DeepSeek。共享快照会重新采集。

### 验证

- 类型检查、579 项测试、生产编译及 `bin/ai-status-hub-0.6.86.vsix` 打包通过。实际日志补回 130 条 AutoDL 请求，并确认两家无重复计数。

## [0.6.85] - 2026-12-08

### Changed

- AutoDL 状态栏主文字精简为可用余额和 30 天使用百分比。悬停和仪表盘保留完整费用明细。

### 验证

- 类型检查、全部 578 项测试、生产编译及 `bin/ai-status-hub-0.6.85.vsix` 打包通过。

## [0.6.84] - 2026-12-08

### Changed

- AutoDL 状态栏和仪表盘显示 30 天官网消费、可用余额和两者之和。费用进度使用消费除以消费加余额，官网金额缺失时进度条为空。
- AutoDL 连接说明补充在 Network 的 Filter 中输入 `info` 后选择 `user/info` 请求的步骤。

### Fixed

- AutoDL 状态栏在网页余额返回后立即刷新，费用曲线延迟时也可先看到已获取的金额。

### 验证

- 类型检查、全部 578 项测试、生产编译及 `bin/ai-status-hub-0.6.84.vsix` 打包通过。

## [0.6.83] - 2026-12-08

### Added

- AutoDL 支持输入网页登录的 `Authorization` 请求头值，验证后通过 VS Code SecretStorage 保存。
- 仪表盘显示可用余额、DeepSeek-V4.1-Flash 的官网 1D/7D 金额和历史消耗红线。状态栏悬停显示余额及本地、官网金额。

### 验证

- 类型检查、全部 575 项测试、生产编译及 `bin/ai-status-hub-0.6.83.vsix` 打包通过。官网实测余额、消耗接口均能拒绝无效令牌。

## [0.6.82] - 2026-12-08

### Added

- AutoDL 支持从 Claude 的 `c--` 项目日志统计 DeepSeek-V4.1-Flash，按 DeepSeek 官方峰谷费率的五折估算。
- AutoDL 状态栏和仪表盘显示自然日费用，提供 1D/7D 曲线及官网账单入口。

### 验证

- 类型检查、全部 567 项测试、生产编译及 `bin/ai-status-hub-0.6.82.vsix` 打包通过，设计文档同步。

## [0.6.81] - 2026-12-05

### Fixed

- **DeepSeek 官网费用**：手动刷新立即重新查询 1D 和 7D，跳过已缓存结果并复用在途请求。
- **DeepSeek 本地费用**：识别 Claude 日志中的 CCS DeepSeek 模型前缀，按原模型归属和计价，重扫时补入遗漏的历史用量。

### 验证

- 类型检查、全部 563 项测试、生产编译及 `bin/ai-status-hub-0.6.81.vsix` 打包通过，设计文档同步。

## [0.6.80] - 2026-12-03

### Changed

- **DeepSeek 曲线背景**：1D 和 7D 的峰谷着色统一使用 5% 不透明度。

### 验证

- 类型检查、全部 561 项测试、生产编译及 `bin/ai-status-hub-0.6.80.vsix` 打包通过，设计文档同步。

## [0.6.79] - 2026-12-03

### Added

- **DeepSeek 7D 峰谷背景**：按 UTC+8 逐日着色，全天空闲日显示淡绿色，含高峰的日期整天显示淡黄色。

### Changed

- **DeepSeek 1D 峰谷背景**：淡绿和淡红的不透明度从约 15% 降至约 10%。

### 验证

- 类型检查、全部 561 项测试、生产编译及 `bin/ai-status-hub-0.6.79.vsix` 打包通过，设计文档同步。

## [0.6.78] - 2026-12-03

### Added

- **DeepSeek 1D 峰谷背景**：按所选 UTC+8 自然日着色，空闲时段为淡绿色，高峰时段为淡红色。周末、内置节假日和配置的空闲日期全天显示淡绿色（`src/calc.ts`、`src/presenters/dashboard.ts`）。

### 验证

- 类型检查、全部 560 项测试、生产编译及 `bin/ai-status-hub-0.6.78.vsix` 打包通过，设计文档同步。

## [0.6.77] - 2026-12-02

### Fixed

- **网页登录变化后残留旧费用**：状态栏官网请求结束后重新核对会话和生命周期；退出或更换网页登录时立即清除前一账号费用，不仅丢弃旧响应，避免等待下一次刷新期间继续显示旧金额（`src/presenters/statusBar.ts`）。

### 验证

- 复查 0.6.75–0.6.76 悬停布局、后台请求与共享缓存改动；类型检查、全部 558 项测试、生产编译及 `bin/ai-status-hub-0.6.77.vsix` 打包通过。新增退出/更换会话回归，设计文档同步；官网接口仍未使用真实账号凭据实测。

## [0.6.76] - 2026-12-02

### Fixed

- **悬停图形排版**：Account funds 与资金进度条放在同一表格行，Token 图例独立成段，1D/7D 图形各占一行，修复普通换行合并导致的错排（`src/calc.ts`）。

### Added

- **今日官网费用**：DeepSeek 状态栏先显示本地悬停内容，再后台补充今日官网费用及其采集时间；状态栏与仪表盘共用一分钟缓存和在途请求，不重复查询同一天数据。未连接、凭据读取失败、暂停或销毁时不新增/应用无效请求，跨日和币种隔离（`src/presenters/statusBar.ts`、`src/providers/deepseek/webApi.ts`、`src/presenters/dashboard.ts`、`src/types.ts`、`src/i18n.ts`）。

### 验证

- 类型检查、全部 556 项测试、生产编译及 `bin/ai-status-hub-0.6.76.vsix` 打包通过；新增 4 项排版、官网快照、独立加载和失败/暂停回归，设计文档同步。网站接口仍使用夹具验证，未使用真实账号凭据实测。

## [0.6.75] - 2026-12-02

### Changed

- **DeepSeek 状态栏悬停整理**：用账号资金条及金额表、本地 1D/7D 用量表、输入/输出/缓存构成条替代长校正公式和重复配额文字；保留更新时间和刷新/详情/设置/暂停入口，其他供应商显示不变（`src/calc.ts`、`src/presenters/statusBar.ts`、`src/i18n.ts`）。
- 无账单时只显示可用余额，离线保留本地统计，不虚构资金比例或配额窗口。悬停仅读内存，不新增官网查询。

### 验证

- 类型检查、全部 552 项测试、生产编译及 `bin/ai-status-hub-0.6.75.vsix` 打包通过；新增 3 项回归覆盖双语图形/金额、缓存 Token 计数、非法数据及离线悬停，设计文档和索引同步。

## [0.6.74] - 2026-12-02

### Fixed

- 提交前检查修正 DeepSeek CURRENT USAGE 帮助气泡的过时描述，明确官网周期费用会使用已保存会话独立自动刷新；账号总额仍手动校正，中英同步（`src/i18n.ts`）。

### 验证

- 复查本轮全部代码、类型检查、全部 549 项测试、生产编译和 `bin/ai-status-hub-0.6.74.vsix` 打包通过；官网接口仍为夹具验证，未使用真实网站凭据实测。

## [0.6.73] - 2026-12-02

### Changed

- 语言切换按钮移除前置符号，仅显示“中”或“EN”，切换功能不变（`src/presenters/dashboard.ts`）。

### 验证

- 类型检查、全部 549 项测试、生产编译及 `bin/ai-status-hub-0.6.73.vsix` 打包通过；双语按钮断言和设计文档同步。

## [0.6.72] - 2026-12-02

### Changed

- 刷新按钮时间提示去掉 ago/前，显示为 `↻ 12s` / `↻ 12秒`，保留时间数值和刷新逻辑（`src/i18n.ts`）。

### 验证

- 类型检查、全部 549 项测试、生产编译及 `bin/ai-status-hub-0.6.72.vsix` 打包通过；双语模板断言和设计文档同步。

## [0.6.71] - 2026-12-02

### Changed

- 其他供应商曲线标题统一为 5H/7D，移除日期/小时选择旁的 D/H/Date 可见标签，保留下拉功能和本地化无障碍名称（`src/presenters/dashboard.ts`、`src/i18n.ts`）。

### 验证

- 类型检查、全部 549 项测试、生产编译及 `bin/ai-status-hub-0.6.71.vsix` 打包通过；双语标签断言和设计文档同步。

## [0.6.70] - 2026-12-02

### Changed

- 曲线标题去除 DeepSeek 的 curve/曲线文字，使用 `1D (本地/官网)`；所有周曲线统一为 `7D`。金额括号、官网红色及刷新防闪烁逻辑不变（`src/i18n.ts`）。

### 验证

- 类型检查、全部 549 项测试、生产编译及 `bin/ai-status-hub-0.6.70.vsix` 打包通过；双语标题断言与设计文档同步。

## [0.6.69] - 2026-12-02

### Changed

- 移除 COST CURVE 日期选择旁的 Date/日期文字，保留日期下拉框及本地化无障碍名称；其他供应商 5h 的 D/H 缩写不变（`src/presenters/dashboard.ts`）。

### 验证

- 类型检查、全部 549 项测试、生产编译及 `bin/ai-status-hub-0.6.69.vsix` 打包通过；双语标签回归和设计文档同步。

## [0.6.68] - 2026-12-02

### Changed

- **DeepSeek 曲线标题括号**：1D/7D 的本地/官网金额组合加括号，如 `1D curve (¥4.98/¥6.02)`；官网金额保持红色，沿用独立节点和刷新防闪烁逻辑（`src/presenters/dashboard.ts`）。

### 验证

- 类型检查、全部 549 项测试、生产编译及 `bin/ai-status-hub-0.6.68.vsix` 打包通过；标题与双语 HTML 断言更新，设计文档同步。

## [0.6.67] - 2026-12-02

### Changed

- **DeepSeek 曲线标题合并金额**：1D/7D 标题改为“曲线名 本地金额/官网金额”，官网金额为红色，移除下方独立 Website cost 金额行。加载期间保留金额，相同数值不重写节点，错误状态放在悬停提示，切换周期清除旧官网值（`src/presenters/dashboard.ts`、`src/calc.ts`）。
- **紧凑控件与窗口标签**：非 DeepSeek 5h 曲线 Date/Hour 改为 D/H，所有 7D 曲线 Select window 改为 Date；详细用量与历史窗口改为 5H、7D、30D，DeepSeek 保留 1D/7D，三十天改为 30D，中英同步（`src/i18n.ts`）。

### 验证

- 类型检查、全部 549 项测试、生产编译及 `bin/ai-status-hub-0.6.67.vsix` 打包通过；新增 3 项回归并扩充标题纯函数断言，覆盖标题刷新不闪烁、周期隔离和全部供应商双语标签，设计文档同步。

## [0.6.66] - 2026-12-02

### Fixed

- **DeepSeek 顶部费用刷新闪烁**：同周期官网 loading 保留已有金额，避免每轮变成 `—` 再恢复；本地/官网金额只在文字实际变化时更新，采用等宽数字减少宽度跳动。跨周期及真实失败继续清除旧值，双语悬停说明同步（`src/presenters/dashboard.ts`、`src/i18n.ts`）。

### 验证

- 类型检查、全部 546 项测试、生产编译及 `bin/ai-status-hub-0.6.66.vsix` 打包通过；新增连续刷新期间文字节点不重写、真实变化只更新一次、失效后不恢复旧值的回归，设计文档同步。

## [0.6.65] - 2026-12-02

### Added

- **CURRENT USAGE 本地/官网费用**：DeepSeek 的 1D/7D 本地金额后用斜线追加红色官网金额，如 `1️⃣¥4.89/¥6.02  7️⃣¥15.66/¥19.92`。顶部官网金额固定使用 UTC+8 当前日/最近七天，不随历史曲线选择或收起状态变化；网络独立加载，共用曲线缓存与请求合并（`src/presenters/dashboard.ts`、`src/calc.ts`、`src/types.ts`）。
- 官网金额加载中或不可用时显示 `—`，详细状态与统计范围放在双语悬停说明中；周期变化清除旧值并丢弃跨午夜迟到响应，保留原本地金额（`src/i18n.ts`）。

### 验证

- 类型检查、全部 545 项测试、生产编译及 `bin/ai-status-hub-0.6.65.vsix` 打包通过；新增 4 项回归，设计文档和索引同步。官网网络依然使用响应夹具验证，尚未使用真实用户网站凭据实测。

## [0.6.64] - 2026-12-02

### Added

- **DeepSeek 官网费用红线**：1D/7D 先显示绿色本地估算，再独立加载网站内部 cost 接口的红色累计费用；按小时/天桶绘制阶梯线，未来留空。官网账号范围、统计延迟及重新连接说明放在悬停提示（`src/presenters/dashboard.ts`、`src/calc.ts`）。
- **官网查询隔离**：复用已保存的网站会话，15 秒超时、并发合并、成功一分钟缓存、失败短缓存；未连接、认证失败或网络异常仅影响红线。切换周期/供应商/页面及凭据变化时丢弃旧结果，不阻塞仪表盘；无本地日志时也可选择官网历史日期（`src/providers/deepseek/webApi.ts`、`src/extension.ts`、`src/providers/base/types.ts`）。

### 验证

- 类型检查、全部 541 项测试、生产编译及 `bin/ai-status-hub-0.6.64.vsix` 打包通过；新增 10 项回归并同步设计文档、索引和双语说明。网络使用响应夹具验证，尚未使用真实用户的网站登录凭据实测。

## [0.6.63] - 2026-12-02

### Changed

- **曲线时间轴与实线区分**：横轴时间标签改为蓝色，对应纵向实线使用淡蓝色，虚线保留原色；刻度绑定实线网格，避免时间文字和网格错位（`src/presenters/dashboard.ts`）。
- **DeepSeek 时间标签精简**：1D 横轴显示小时数字 0、2、4…24，7D 只显示日期（如 11.30）；悬停提示继续显示完整时间（`src/calc.ts`、`src/presenters/dashboard.ts`）。

### 验证

- 类型检查、全部 531 项测试、生产编译及 `bin/ai-status-hub-0.6.63.vsix` 打包通过；新增周曲线日期回归并扩充颜色、刻度对齐、日曲线简写及完整气泡时间断言；设计文档同步。

## [0.6.62] - 2026-12-02

### Added

- **费用曲线纵向网格**：5h 每半小时绘制，偶数个半小时为实线、奇数为虚线；7D 每天绘制实线；DeepSeek 1D 每小时绘制，偶数小时实线、奇数小时虚线。均以所选窗口起点为基准，独立于横轴标签省略，切换日期及刷新时使用当前范围（`src/calc.ts`、`src/presenters/dashboard.ts`）。

### 验证

- 类型检查、全部 530 项测试、生产编译及 `bin/ai-status-hub-0.6.62.vsix` 打包通过；新增 7 项回归，覆盖网格间隔、实虚线、无效范围、未来空数据和图表复用切换日期；设计文档同步。

## [0.6.61] - 2026-11-30

### Fixed

- **停用过程中的监听器清理**：在扫描尚未结束时停用或替换 Provider，异步发现阶段结束后再次核对生命周期并释放原解析器与 Cline 监听器；再次启用正常重建（`src/services/localUsageService.ts`）。
- **临时文件访问失败误判删除**：Claude/Kimi/Codex 和 Cline 只在 ENOENT/ENOTDIR 时清理条目，EACCES 等暂时失败保留既有用量并重试，避免统计瞬间归零（`src/providers/*/localParser.ts`、`src/services/localUsageService.ts`）。
- **API 等待后回退旧额度**：本地额度超过短刷新周期后重新采集，沿用上次窗口和保留天数，不重复单次 force（`src/services/localUsageService.ts`）。

### 验证

- 类型检查、全部 523 项测试、生产编译及 `bin/ai-status-hub-0.6.61.vsix` 打包通过；新增 5 项回归并扩充 Cline 断言，设计文档同步。真实 CPU 对照仍标记为上一版 0.6.60 的测量结果，本版只补上述边界。

## [0.6.60] - 2026-11-30

### Fixed

- **Codex 目录重复遍历**：活动/归档根接入共享目录索引，聚合和本地额度回退复用活动文件列表，保持原有递归范围及归档额度隔离（`src/providers/codex/localParser.ts`）。
- **Cline 来源重复遍历**：Kimi/GLM 的 Cline 消息文件接入目录索引，保留存储范围过滤与元数据缓存；默认只监听对应扩展的 globalStorage 子目录，刷新/释放及静默删除同步处理（`src/services/localUsageService.ts`）。
- **未变化共享快照反复序列化和写盘**：独立 v2 命名空间把历史正文与百字节级心跳分离；未变化数据按值比较后只更新心跳，预热跟随窗口不重读历史；内容变化只序列化一次。保留原子发布与采集锁，覆盖不匹配/过期/损坏心跳和时钟回拨（`src/services/cacheService.ts`）。

### 验证

- 类型检查、全部 518 项测试、生产编译和 `bin/ai-status-hub-0.6.60.vsix` 打包通过；新增 11 项回归，设计文档与索引同步。
- 本机六个已实现供应商在清单有效且日志未变化轮次均为 0 次目录/JSONL 正文读取。Codex 聚合约 6.8 ms、额度回退约 3.7 ms；共享快照续期约 2.6 ms（前版 39.3 ms），预热跟随读取约 0.2 ms（前版 8.8 ms）。三个独立进程只执行一次冷采集，后续未变化轮次历史快照正文重读为 0。
- **真实 VS Code CPU 对照**：VS Code 1.148.0、24 逻辑线程、六供应商、5 秒短刷新，独立配置下 0.6.57→0.6.60 的稳定阶段扩展宿主平均占用：单窗口 3.6827%→0.1543%（降低 95.81%），三窗口合计 11.5980%→0.3267%（降低 97.18%）。已用 Windows 原生计数器交叉核对采样精度；首次历史扫描仍有短时峰值。条件及数据见本地估算设计和 `docs/cpu-benchmark-2026-11-30.csv`。
- **真实仪表盘 CPU**：确认页面实际绘制图表后测得，单窗口整体均值约 0.27%–0.57%；三个 Codex 仪表盘等待 25 秒后延长采样约 47 秒，扩展宿主平均 0.4906%、整体平均 1.3722%、整体峰值 4.2594%。打开后的较短采样会包含更多自动刷新开销；完整条件、各模型与基线数据见本地估算设计和 `docs/cpu-dashboard-benchmark-2026-11-30.csv`。

## [0.6.59] - 2026-11-30

### Fixed

- **Kimi 未变化轮次仍重复遍历目录**：Kimi/Claude 共用 LocalUsageService 的日志路径索引，Windows/macOS 原生目录事件使索引失效，普通内容追加继续按原周期检查。每 60 秒完整核对；监听失败、缺失根及非原生平台按 30 秒降级发现，手动刷新立即重新发现并保留增量解析状态（`src/services/localUsageService.ts`、`src/providers/kimi/localParser.ts`、`src/providers/claude/localParser.ts`）。
- **目录监听资源释放**：拓扑变化关闭旧监听器并在下次发现时重建；停用/替换 Provider 和扩展退出时释放资源。已知文件删除即使未收到事件也能清理统计（`src/providers/base/types.ts`、`src/extension.ts`）。

### 验证

- 类型检查、全部 507 项测试、生产编译和 `bin/ai-status-hub-0.6.59.vsix` 打包通过；新增 15 项目录发现、降级、资源释放和真实原生监听回归，设计文档同步。
- 本机 34,474 条 Kimi 记录未变化时完整聚合约 15–21 ms（原约 313 ms，0.6.58 约 205–249 ms），每轮目录读取由 2791 次降至 31 次，JSONL 正文读取为 0；监听器空闲 1200 ms 测得 CPU 时间 0 ms。实际 VS Code CPU 百分比待安装确认。

## [0.6.58] - 2026-11-30

### Fixed

- **后台 CPU 持续升高**：Codex 未变化日志不再全量读取计算哈希，本地额度复用文件级解析结果。Claude/Kimi/Codex 正常追加只读取新增字节；保留累计 Token、模型、跨批去重，半行、截断和重写可安全重试（`src/providers/*/localParser.ts`、`src/services/localUsageService.ts`）。
- **多窗口重复扫描**：相同采集配置的窗口通过 CacheService 排他锁与原子快照复用本地用量/额度；保持采集窗口优先，退出后可接管，异常释放及遗留锁恢复，存储不可写时回退独立采集（`src/extension.ts`、`src/services/cacheService.ts`）。
- **历史记录重复计价与排序**：复用已计价对象、按模型/日期峰谷批量读取费率，Cline 文件按元数据缓存；配置变化重新计价，滚动窗口和跨日统计继续更新。手动刷新绕过共享 TTL 并保留增量状态（`src/config.ts`、`src/services/localUsageService.ts`、`src/services/scheduler.ts`）。

### 验证

- 类型检查、全部 492 项测试、生产编译和 `bin/ai-status-hub-0.6.58.vsix` 打包通过；新增 20 项性能/正确性回归，同步设计文档和索引。
- 本机约 1.03 GB / 191 个 Codex 日志：未变化扫描由约 1183 ms 降至 11 ms，额度读取由约 2853 ms 降至 10 ms，均不再读取 JSONL 正文；三个独立进程仅一个执行首次扫描，其余复用快照。此为独立脚本结果，实际 VS Code CPU 百分比待安装观察。

## [0.6.57] - 2026-11-25

### Changed

- **DeepSeek 费用单行显示**：Current Usage 的 1D / 7D 费用合并为 `1️⃣¥1.60    7️⃣¥19.18`，保留悬停标签与自然日口径说明（`src/presenters/dashboard.ts`、`src/i18n.ts`）。
- **1D 曲线日末坐标**：右端次日零点显示为 24:00:00，气泡同步；日初仍为 00:00:00，切换日期后复用图表也使用当前日末，7D 格式保持原有行为（`src/calc.ts`、`src/presenters/dashboard.ts`）。

### 验证

- 类型检查、全部 472 项测试、生产编译及 `bin/ai-status-hub-0.6.57.vsix` 打包通过；新增单行图标、日末边界和图表日期切换回归测试。

## [0.6.56] - 2026-11-25

### Changed

- **DeepSeek 自然日统计**：仪表盘 5h 改为 1D，按 UTC+8 每天 0 点至次日 0 点累计；7D 累计今天及前六个自然日。日曲线、历史分桶、日期选择和调度锚点同步调整，其他供应商保持原有窗口。
- **独立用量展示**：余额信息之外显示 1D / 7D 本地估算费用，范围和来源说明放入中英双语悬停提示。

### Fixed

- **旧滚动窗口混入前一天用量**：DeepSeek API、离线和旧缓存恢复均重新计算自然日边界，排除未来记录。调整涉及 `src/calc.ts`、`src/services/localUsageService.ts`、`src/services/scheduler.ts`、`src/services/historyService.ts`、`src/presenters/dashboard.ts` 和 `src/i18n.ts`。
- **详细用量时区一致性**：小时/月分组及展开视图统一 UTC+8，本月从月初 0 点起累计；历史日期短标签在西半球电脑上也不会提前一天。
- **官网账单核对**：11 月 19—25 日官网费用 ¥25.9935，本机同日估算 ¥19.1176，差 ¥6.8759（26.45%）；逐日明细见 `docs/deepseek-usage-comparison.csv`，数据覆盖和统计口径说明见 Dashboard 设计文档。原始导出目录及 ZIP 排除 VSIX 打包。
- **辅助请求差异验证**：记录自动输入建议未写入普通会话日志的证据，以及关闭建议后两轮请求的费用、缓存和其他 Token 与官网完全一致的控制实验；不按固定倍率补齐历史用量。

### 验证

- 类型检查、全部 469 项测试、生产编译及 `bin/ai-status-hub-0.6.56.vsix` 打包通过。新增自然日边界、UTC/西半球主机时区、月初及展开视图、旧缓存恢复、官网费用对照和中英 WebView 脚本回归测试；实际 VS Code 展示待安装确认。

## [0.6.55] - 2026-11-18

### 修复

- **鲸鱼标识仍显偏下**：为鲸鱼字形增加独立包装，仅向上微调 0.1em（标题字号下约 1px），保留外层居中和帮助区域；其他 Provider 标识不应用该偏移。

### 验证

- 类型检查、全部 461 项测试、生产编译及 VSIX 打包通过。实际字形视觉位置待安装确认。

## [0.6.54] - 2026-11-18

### 修复

- **标题模型标识偏下**：移除 provider-logo 的 -0.2em 垂直偏移；Current Usage / Detailed Usage 采用 Flex 垂直居中，帮助入口使用统一行高，SVG 去除内联基线空隙。热力图帮助标识同步对齐，保留悬停说明与键盘访问。

### 验证

- 类型检查、全部 461 项测试、生产编译和 VSIX 打包通过；实际 Emoji 外观受字体影响，视觉效果待安装确认。

## [0.6.53] - 2026-11-18

### 修复

- **热力图空数据后无法恢复**：提交前检查发现空历史替换了 DOM 却保留旧静态模板缓存；清空缓存、周列数与天数后，再收到历史会重建热力图。
- **旧图表实例清理**：空历史移除 Canvas 时销毁并释放两个日图表实例，避免恢复后继续更新已脱离页面的 Canvas；异常被捕获，重复空数据不会重复销毁。

### 验证

- 新增先失败后通过的实际 WebView 回归，覆盖有数据→空→恢复→再次空、天数清零和图表实例释放。
- 完成待提交变更检查；类型检查、全部 461 项测试、生产编译及 VSIX 打包通过，实际视觉交互仍需在 VS Code 中验证。

## [0.6.52] - 2026-11-18

### 修复与调整

- **热力图月份单行**：月份文字不再被限制在单个格子宽度内；改为按月跨周列的 Grid 标签并禁止换行，避免页面长文本换行规则把日期行逐字挤成多行，保留标签气泡。
- **宽屏双图间距**：取消图间距最大 28px 限制，原尺寸两张图之外的横向余量用于拉开图间空白；仍先缩间距至 4px 再同比缩放格子，始终并排。
- **标题简化**：Token usage heatmap (input + output) 改为 Total token heatmap；中文为 总 Token 热力图。

### 验证

- 新增月份跨列/新标题回归，更新宽屏间距和 CSS 应用回归，均先验证旧行为失败后修复。
- 类型检查、全部 460 项测试、生产编译及 VSIX 打包通过；实际窗口视觉效果待安装验证。

## [0.6.51] - 2026-11-18

### 调整

- **DeepSeek 状态栏余额**：将 Balance ¥9.47 / 余额 ¥9.47 改为 💰¥9.47，图标紧邻金额；金额、币种、百分比、警告及悬停说明保留原逻辑。

### 验证

- 更新余额回归并先验证旧行为失败；类型检查、全部 459 项测试、生产编译及 VSIX 打包通过。

## [0.6.50] - 2026-11-18

### 新增

- **周期曲线累计金额**：Cost Curve 的 5h / 7d 标题后显示所选周期累计费用，例如 5h curve (¥1.71)、7d curve (¥6.71)，随当前 Provider 币种和周期切换更新。
- **更新边界**：读取最后一个有效累计采样，跳过未来 null，不重复相加累计点；无数据不显示假零，真实零费用显示 0.00。切换周期立即移除旧金额，同周期刷新保留已有金额，图表库未加载也可更新标题。

### 验证

- 三项先失败后通过的回归覆盖金额格式、人民币/美元、缺失与零、未来空段，以及两种窗口的标题更新、同周期保留和切换清理。
- 类型检查、全部 459 项测试、生产编译及 VSIX 打包通过，实际界面待安装验证。

## [0.6.49] - 2026-11-18

### 调整

- **DeepSeek 图标金额**：金额行改为花朵＋花费、钱袋＋余额、房屋＋总额，三项分别有本地化悬停和键盘提示；金额格式与消费比例公式保持原逻辑。校正按钮改为 🎯，悬停和辅助标签保留 Calibrate / 校正，点击功能不变。
- **热力图始终并排**：取消固定 60% 缩放；宽度足够时恢复 12px 格子和 2px 格间距，先将两图间距从 28px 收窄到 4px，再按剩余宽度同比缩小。容器和窗口尺寸变化后自动重新计算，拉宽恢复原尺寸；两图共用比例，数据和提示不变。

### 验证

- 新增并验证失败后通过的图标金额与布局回归，覆盖两种币种、气泡、最小图间距、同比缩放、拉宽恢复、不同历史列数和真实 WebView CSS 变量更新；更新旧余额节点回归以检查独立余额项及失效清理。
- 类型检查、全部 456 项测试、生产编译及 VSIX 打包通过。实际 VS Code 视觉效果待安装验证。

## [0.6.48] - 2026-11-18

### 调整与修复

- **模型标识帮助入口**：Current Usage、Detailed Usage 及热力图帮助处的 ⓘ 改为当前模型标识；沿用状态栏的 GLM、火山、DeepSeek、Kimi 等标识。Codex 和 Claude 使用内联 SVG，保留悬停说明与键盘访问，随切换同步更新，附第三方图标来源说明。
- **热力图缩小**：Token 和费用热力图格子/列宽从 12px 改为 7.2px、间距从 2px 改为 1.2px，即原尺寸的 60%；保留数据、日期和费用提示。
- **切换时宽度稳定**：复用 Dashboard 当前编辑器列，不再每次切换模型都要求旁侧分栏；滚动条固定占位，卡片/Canvas 避免内容撑宽，保留用户手动调整面板宽度能力。

### 验证

- 两项先失败后通过的回归覆盖原编辑器列保留、七个 Provider 标识及可访问提示。类型检查、全部 453 项测试、生产编译及 VSIX 打包通过；实际 VS Code 分栏与视觉效果待安装验证。

## [0.6.47] - 2026-11-18

### 修复

- **Edit Setting 恢复用户设置页面**：移除插件内金额选择/输入弹窗，改用 VS Code 图形用户设置命令，以完整 ID 同时筛选 DeepSeek Initial Amount（初始金额）和 Base Cost（基础费用）。不再依赖宽泛文本搜索，不受默认 JSON 编辑器偏好影响。
- **保持校正边界**：打开设置不修改金额、不请求网页，不触发校正成功刷新；用户修改设置仍沿用现有配置刷新和本机后备逻辑。命令失败捕获并显示错误，不切换到插件内编辑器。

### 验证

- 新行为回归先失败后通过，覆盖命令参数、两项设置注册、无金额弹窗/配置写入/网页查询及命令失败处理。
- 类型检查、全部 451 项测试、生产编译和 VSIX 打包通过。已核对 VS Code 官方命令实现，实际窗口交互待安装后验证。

## [0.6.46] - 2026-11-18

### 修复

- **DeepSeek Edit Setting 金额不可见**：改为直接选择“初始金额 / 基础费用”，输入框显示当前有效金额，不再依赖 VS Code 设置搜索页；默认分别为 10 和 0。编辑无需网页凭据，不触发网页账单请求。
- **输入与持久化**：初始金额必须大于 0，基础费用允许 0；取消或非法输入不修改设置。两项金额统一优先保存到本机用户设置，写入失败使用本地扩展存储后备，兼容旧初始金额后备；后续手动配置优先，保存成功刷新余额统计。

### 验证

- 回归覆盖两项直接编辑、当前值、校验、取消、保存失败、基础费用后备恢复及手动配置优先。
- 类型检查、全部 450 项测试、生产编译和 VSIX 打包通过；尚未在实际 VS Code 窗口中验证新弹窗。

## [0.6.45] - 2026-11-18

### 修复

- **DeepSeek 校正提示无法保存初始金额**：设置写入改用显式 Global 目标；VS Code 拒绝写入用户设置时，改为保存到本机扩展持久化存储，校正不再因单一设置写入失败而丢失。
- **恢复与手动设置优先级**：后备金额跨重启生效，记录旧显式设置值以识别后续手动修改；手动设置变更或用户设置写入成功时清除旧后备。只有两种存储都失败时才报告校正保存失败。
- **隐私与损坏数据**：后备只包含金额和旧设置值，无凭据或账单原文；忽略非法后备，日志仅输出固定说明，不记录异常原文。

### 验证

- 新增三项先失败后通过的回归：设置写入失败后的后备、重载恢复、手动修改与清理、损坏/双存储失败，以及真实校正流程到 API 余额消费计算。
- 类型检查、全部 449 项测试、生产编译及 VSIX 打包通过。现场设置文件有效且非只读；原版本未记录具体写入异常，因此不将某个宿主拒绝原因冒充已证实根因。

## [0.6.44] - 2026-11-18

### 新增与调整

- **DeepSeek 基础费用与初始金额**：基础费用默认 0、初始金额默认 10。手动校正后，将“官网累计消费＋可用余额－基础费用”保存到本机用户设置；日常消费＝初始金额－API 当前余额，百分比＝消费÷初始金额，基础费用只在校正时扣一次。
- **停止自动网页查询**：余额轮询不再读取网页令牌或查询网页账单。按钮改为“校正”，位于“消费 · 余额 · 初始”金额行后；校正只读取网页概览，不再读取充值订单。弹窗新增 Edit Setting，可直接修改金额设置，保留手动复用已保存网页登录凭据。
- **精简仪表盘说明**：DeepSeek 的长金额说明和公式改为进度条气泡；其他模型共有的费用口径、本地统计范围及热力图说明改为帮助气泡。AGENTS.md 新增长说明默认收进气泡/帮助图标的规则。

### 验证

- 回归覆盖校正公式、浮点金额、基础费用只扣一次、后台仅余额 API、单概览请求、本机用户设置持久化/失败、Edit Setting、按钮同行顺序、气泡及切换清理。
- 类型检查、全部 446 项测试、生产编译及 VSIX 打包通过。安装后重载窗口；充值、更换账号/币种或修改基础费用后，可手动校正或编辑初始金额。

## [0.6.43] - 2026-11-18

### 新增

- **DeepSeek 官网账号统计**：以独立网页登录凭据查询官方用量概览与账单，只读获取累计消费、当前可用余额和同币种充值订单汇总；Dashboard 与状态栏显示按用户选择的“累计消费÷（累计消费＋当前可用余额）”计算的资金使用比例。
- **独立网页连接入口**：Current Usage 按钮和命令面板提供 F12/Network/get_user_summary/Authorization 值的分步指引，password 框输入、验证后保存到独立 SecretStorage；不读取浏览器 Cookie、不记录令牌或原始账单。切换 API Key 清除旧网页登录，退出 DeepSeek 清除自己保存的网页凭据。

### 口径与边界

- 累计充值统计已支付订单原额，包含后续退款/拒付订单，不含赠金；单列退款/拒付订单原额，不冒充部分退款明细。币种隔离、订单去重与状态检查；缺失数据不当零，网页失败不破坏 API 余额和本地统计。
- 网页数据可能延迟约 5 分钟，按现有调度周期更新；与本地费用估算分开。网页登录暂不自动续期；账号身份一致由用户确认。接口/字段依据官方公开前端，实际账号需安装并连接后验证。

### 验证

- 新增十项回归，核心功能先失败后实现；覆盖解析、比例、币种、重复/无效订单、只读路由/TLS/超时、凭据隔离与脱敏、密码流程、实际 WebView、状态栏、命令刷新及退出。
- 类型检查、全部 442 项测试、生产编译及 VSIX 打包通过。

## [0.6.42] - 2026-11-17

### 修复

- **DeepSeek 自动价格读取补充防护**：0.6.41 仅修正价格 schema，读取层仍可能接受宿主注册中的隐式零默认值。现在通过 WorkspaceConfiguration.inspect 区分显式用户/工作区/文件夹及语言覆盖与默认值，动态定价只采纳显式有效数值；保留明确的 0、null 自动回退和自定义价格。
- **异常与非法覆盖回退**：配置检查异常、缺失、非数值、负数及非有限值不再替代自动费率。火山等固定费率 Provider 继续使用原注册默认值。

### 验证

- 新增两项回归，先模拟宿主 get 价格全零、inspect 仅含默认零并复现，再验证修复；覆盖显式层级优先级、零值、null 和错误输入。费用链路回归同时使用该失败模式验证每日费用、曲线及热力图。
- 类型检查、全部 432 项测试、生产编译及 VSIX 打包通过。现场确认 0.6.41 已运行且 Pricing 全零；真实宿主配置快照未取得，隔离实例因 Crashpad 启动失败，实际窗口需安装后复核。

## [0.6.41] - 2026-11-17

### 修复

- **DeepSeek Token 有数据但费用全零**：16 个可选价格覆盖配置只声明 number 且没有默认值，VS Code 自动补 0，意外覆盖 Provider 自动费率。改为 number|null、显式 default:null；ConfigService 跳过空值并回退至全局或内置费率，保留用户明确设置的 0。
- **恢复全部费用视图的数据来源**：本地会话按正确费率重算后，费用曲线、每日费用及费用热力图恢复有效值；不修改日志、模型渠道归属或官方余额。升级后需重载窗口以加载新配置定义，再刷新用量。

### 验证

- 新增两项回归，先按 VS Code 配置注册规则复现零价格/零费用，再修复通过；覆盖自动费率、峰谷、USD、零覆盖、空值回退，以及 LocalUsageService 到 HistoryService 每日费用/曲线/热力图链路。
- 类型检查、全部 430 项测试、生产编译及 VSIX 打包通过。

## [0.6.40] - 2026-11-17

### 修复

- **Kimi 网页自动续期主机错误**：此前将 AuthService 刷新请求发往 www.kimi.com，匿名实测返回 404；现改为官方网页配置使用的 auth.kimi.com。无效样例令牌在正确地址返回 401/REASON_INVALID_AUTH_TOKEN，确认路由到达认证服务。沿用已有 SecretStorage 凭据，续期失败仅记录固定消息或 HTTP 状态。

### 改进

- **月度图例显示用量**：色块旁直接显示 Kimi、Code 各自占月额度的百分比，保留悬停详细比例；格式化在 calc.ts，独立文本节点避免覆盖色块。
- **简短缺失提示**：英文改为 Monthly usage unavailable. Refresh or reconnect.，共 6 个单词，同步中文和设计文档。

### 验证

- 修正续期域名与图例数值回归断言，先失败后通过；类型检查、全部 428 项测试、生产编译和 VSIX 打包通过。匿名请求只验证路由，不代表真实账户已续期成功；刷新令牌若已失效仍需重连。

## [0.6.39] - 2026-11-17

### 新增

- **Kimi 月度双色进度条**：共享月池按蓝色 Kimi、橙色 Code 显示，下方配同色图例；悬停分段或图例可查看占月额度及占已用额度的比例。Kimi 为总量减 Code，剩余空白为未用额度；字段缺失、矛盾或独立 Code 月限额保留原显示。
- **可选网页登录自动续期**：新增第二个密码框接收 refresh_token 的 Value，与 access_token 整体保存到独立 SecretStorage。月度查询 401 时最多续期一次并重试；支持令牌轮换、并发去重、旧访问令牌兼容及退出/重连期间保护。续期失败保留凭据及 Coding 配额，刷新令牌失效仍需重连。

### 改进

- **详细登录指引**：模态框按六步说明 F12、Application、Local Storage、网站域名及 Key 对应完整 Value，说明可选刷新凭据、有效期不固定和凭据敏感性。同步中英文文案及设计文档。

### 验证

- 核心续期与分段测试先失败后通过；类型检查、全部 428 项测试、生产编译和 VSIX 打包通过。使用合成响应验证，未使用真实账户令牌，实际账号自动续期需连接后验证；网页内部接口可能变化。

## [0.6.38] - 2026-11-17

### 新增

- **Kimi 网页会员月度总使用量**：Coding API 未返回月总量时，补充查询订阅页实际使用的 GetSubscriptionStats RPC，解析会员总比例与 Kimi Code 占会员池比例；两者不相加，不把 Code 份额冒充独立配额。
- **独立网页授权入口**：先尝试现有授权；不兼容时可在 Dashboard 点击“连接网页会员额度”或使用专用命令，输入同账号网页 access_token。先验证后保存到独立 SecretStorage，不发送到 Coding API；退出 Kimi 清除网页令牌。取消、验证或存储失败保留旧令牌。
- **来源口径与时间**：状态栏和 Dashboard 区分网页会员池份额，expire_time 显示“额度到期”，不猜测下次重置时间；网页失败保留原五小时/周统计。

### 验证

- 官方公开前端及内嵌 protobuf 描述符确认接口/字段；匿名实测 401，未读取用户已登录浏览器或真实账户响应。网页与 Coding 令牌是否同账号由用户确认，网页令牌过期需重新连接；内部网页接口后续可能变化。
- 新增十项解析、授权隔离、网络/TLS/超时、存储脱敏、WebView 交互、命令刷新/退出回归；核心功能先失败后通过。类型检查、全部 422 项测试、生产编译及 VSIX 打包通过。

## [0.6.37] - 2026-11-17

### 修复

- **大日志扫描内存峰值**（LocalUsageService、Claude/Kimi/Codex 解析器）：原实现整文件读取并拆分，在多个供应商并行扫描大日志时可能耗尽扩展宿主内存。统一改为 64 KiB 流式读取，只保留精简用量记录；Codex 内容指纹也增量计算，配额扫描不再积累无用的输出条目。
- **超长记录防护**：单条 JSONL 记录上限 8 MiB，超长记录跳过并记录数量警告，正常后继记录继续统计。若该记录含用量，该条不会计入；不修改原始日志。读取失败保留旧缓存并关闭流。
- **打包排除临时文件**：.vscodeignore 增加 .tmp/ 和 tmp/，压力测试工具不会进入安装包。

### 验证

- 新增六项流式读取回归，先复现再修复：UTF-8 跨块/CRLF/EOF、超长记录、异常和缓存、三种原生格式、Codex 累计差分、同元数据重写及配额提取。
- 类型检查、全部 412 项测试、生产编译及 VSIX 打包通过。现场七个扫描器在独立受限 old-space 进程中完成扫描，采样 heap 峰值约 39 MiB，进程峰值约 155 MiB；不代表整个 VS Code 的内存。
- 崩溃 minidump 确认为 OUT_OF_MEMORY（0xe0000008）。本次修复消除本扩展的明确内存风险，但不能据此排除其他扩展共同影响；需安装新版本后观察真实宿主稳定性。

## [0.6.36] - 2026-11-17

### 修复

- **DeepSeek 本地七天统计全零**（Scheduler、Dashboard）：余额接口没有周限额和重置时间，原逻辑却将刷新时刻当作七天起点，排除了历史请求。无周限额时改用最近七天；短 tick、旧磁盘锚点、Dashboard 聚合/热力图/成本曲线一并修复。DeepSeek 无余额或离线时也使用滚动本地范围。
- 保留其他供应商的官方周周期；仅有余额的 DeepSeek 不生成官方周配额。Balance、Granted、Top-up 仍分别代表账户总余额、赠送余额和充值余额，不是本地累计费用。

### 验证

- 集成回归先复现 0 次请求，再验证一天/六天前记录计入、八天前记录排除，覆盖余额响应、短 tick、离线与旧状态/磁盘锚点修复。
- 类型检查、全部 406 项测试、生产编译和 VSIX 打包通过；现场重算七天历史恢复非零，Token 及费用保持日志实际值，未混入火山 Economy。

## [0.6.35] - 2026-11-16

### 新增

- **DeepSeek 官方供应商 🐋**：独立 Dashboard、状态栏、Claude 本地日志、费用和账户余额；与火山 Economy 模型及供应商缓存分开。
- **安全登录和余额**：API Key 密码输入，官方只读 GET /user/balance 验证成功后保存独立 SecretStorage；支持环境变量回退、私有退出、15 秒超时、显式 TLS 校验和禁止重定向。显示真实 CNY/USD 总余额、赠送及充值余额，不虚构五小时/周限额。
- **官方价格**：Flash 当前及兼容别名、V4 Pro 的 CNY/USD 缓存与峰谷费率；2026 年中国节假日、额外空闲日期和供应商独立价格覆盖。未知历史模型仅计 Token，待配置价格；不含存储时长及工具额外收费。

### 修复

- Dashboard 默认模型价格改从当前供应商定价器读取，保留峰谷和币种规则；余额查询首次失败显示错误而非永久加载。

### 验证

- 新增 14 项 DeepSeek 回归，涵盖注册、日志分流/去重、余额结构及币种、TLS/HTTP/超时、凭据验证/异常/隔离、价格边界/假期/覆盖及真实 WebView 展示和清除。核心功能先失败后通过。
- 类型检查、全部 405 项测试、生产编译及 VSIX 打包通过。测试使用合成数据，未访问用户真实 DeepSeek 账户；真实余额需用户在 VS Code 输入 Key 后验证。同名跨渠道日志仍需显式归属设置。

## [0.6.34] - 2026-11-16

### 修复

- **GLM 退出登录凭据隔离**（`src/providers/glm/auth.ts`）：实现供应商私有 signOut，只删除 GLM 的 SecretStorage 密钥，避免通用分支误删 Kimi 凭据；删除失败或存储未初始化时保留登录状态，显示中英双语固定错误。
- **Kimi 会员额度入口**（`src/presenters/dashboard.ts`）：更新为用户确认可访问的 settings/subscription?tab=quota 页面。
- 同步设计文档，修正 README 中火山套餐已支持查询的说明及 GLM 官方归属示例。

### 验证

- 提交前复核当前全部供应商、窗口费用、月度配额及凭据相关改动；新增 GLM 私有退出成功/存储异常回归，并更新 Kimi 入口断言，先失败后通过。
- 类型检查、全部 391 项测试、生产编译、VSIX 打包通过。
- Kimi 月度数据仍取决于官方接口是否返回月字段；火山 COST 为 API 等价估算，不是 Coding Plan 套餐扣量金额。

## [0.6.33] - 2026-11-16

### 修复

- **GLM 官方请求误计入火山**（`src/calc.ts`）：按已核对的 Claude 回复名保留官方 `glm-5.3-flash`，13 点后切回官方不再受旧时间规则影响；火山 `glm-5-3-flash` 仍按历史分界处理，显式会话、命名空间和模型覆盖优先。两渠道的 requestedModel 相同，不据此归属。
- **GLM 五小时边界错误**（LocalUsageService、Scheduler、Dashboard）：本地费用、Token、请求数及历史范围按滚动五小时统计，替代官方下次重置时间减五小时；保留官方重置提示及下单日起七天的周边界。
- 同步双语配置说明、README 和设计文档，保持费用与官方积分独立。

### 验证

- 四项渠道与窗口回归先失败后通过；类型检查、全部 389 项测试、生产编译及 VSIX 打包通过。
- 使用本机原日志重算时，GLM 当前五小时和周窗口均有 40 次请求、API 等价估算费用约 ¥6.75；这批官方记录不再计入火山。数值会随新请求及窗口移动变化。

## [0.6.32] - 2026-11-16

### 修复

- **Current Usage 零费用消失**（`src/presenters/dashboard.ts`、`src/types.ts`）：五小时与周窗口费用为 0 时也显示 COST 和 0.00 金额，避免 GLM、Kimi 空窗口被误认为未统计；正费用正常显示，沿用各供应商币种与现有双语标签。
- 复用 calc.ts 的 fmtCurrency 在消息构建时生成费用文本，保持官方配额、本地费用和供应商渠道隔离，不把历史周期数据移入当前窗口。

### 验证

- 新增真实 Store → Dashboard → WebView 回归，覆盖 GLM、Kimi、火山的零/正费用及刷新回零；先失败后通过。类型检查、全部 385 项测试、生产编译及 VSIX 打包通过。

## [0.6.31] - 2026-11-16

### 修复

- **Kimi 月度区域消失**（`src/presenters/dashboard.ts`）：旧缓存或响应无月字段时保留共享月额度区域，显示破折号、“尚未获取月度额度”及官方订阅页入口；获得实际月数据后恢复百分比和重置时间，不伪造 0%。
- **仪表盘旧数据等待轮询**（`src/extension.ts`）：打开/切换已有数据的 Dashboard 立即刷新对应供应商；新实例和正在加载的请求沿用原先首轮 tick，避免延迟或重复刷新。
- **安全诊断**：启动日志显示运行版本，Kimi 查询仅记录窗口字段可用性的布尔值，不记录密钥、用量数值或响应原文；同步双语文案及文档。

### 验证

- 新增月度 DOM 缺失→可用更新、打开/切换刷新回归，先失败后通过；类型检查、全部 384 项测试、生产编译及 VSIX 打包通过。
- 现场确认 0.6.30 已安装且 bundle 匹配，多个窗口持续更新共享缓存，读到的旧缓存没有月字段。工具侧没有当前 SecretStorage 登录，未取得账户实时响应，不宣称真实月度数值已查询成功。

## [0.6.30] - 2026-11-16

### 新增

- **Kimi 月度额度**（`src/providers/kimi/api.ts`、`src/calc.ts`）：解析官方 usages.limit_month_total 与 limit_month_code，分别显示会员共享月池和 Kimi Code 月池的已用百分比及服务端重置时间；沿用现有登录，不增加凭据。
- **月度显示**（Dashboard、状态栏）：Dashboard 与 tooltip 分别展示两个可选月池；新套餐无周限额时隐藏周行，只有月数据时状态栏显示月百分比。未返回字段不伪造成 0%，加油包月预算不混为套餐用量。

### 修复

- 兼容旧 usage / limits 数据：按窗口时长识别 5 小时，保留旧绝对计数优先级并支持 remaining 推算 used，避免乱序取错窗口。
- Kimi 查询显式校验证书、禁止重定向，HTTP/结构/网络错误使用双语通用提示并保护凭据，不以成功零值覆盖旧快照。

### 验证

- 八项月度回归，新增解析/显示先失败后通过；类型检查、全部 382 项测试、生产编译及 VSIX 打包通过。使用官方源码同结构夹具，未读取用户密钥或宣称真实账户现场验收成功；同步设计、索引、双语 README，保持 UTF-8/CRLF。

## [0.6.29] - 2026-11-16

### 调整

- **精简火山费用说明**（`src/i18n.ts`）：英文改为“API estimate; excludes unpriced models.”（5 个单词），中文同步为“API 估算，不含未定价模型。”，Dashboard 与状态栏共用。

### 验证

- 类型检查、全部 374 项测试、生产编译及 VSIX 打包通过；同步编码规范，保持 UTF-8/CRLF。

## [0.6.28] - 2026-11-16

### 安全修复

- **火山配额查询强制校验证书**（`src/providers/volcengine/api.ts`）：显式使用 rejectUnauthorized=true 的 HTTPS Agent，避免继承 NODE_TLS_REJECT_UNAUTHORIZED=0 绕过验证；保留默认主机名/CA 校验和可信额外 CA 支持，结束时销毁 Agent。
- **证书错误提示**（`src/i18n.ts`）：双语提示检查证书链、域名、时间及可信组织代理 CA，不输出底层异常、不将证书错误当作密钥错误；不自动信任未知证书。
- 更新文档中的环境变量排查、完全重启 VS Code 和 NODE_EXTRA_CA_CERTS 使用方式。

### 验证

- 两个 TLS 回归先失败后通过，包含真实本地自签名 HTTPS 握手：环境变量为 0 时仍拒绝连接，测试服务器收到的 HTTP 请求数为 0。证书/私钥仅为公开测试夹具，不随 VSIX 打包。
- 类型检查、全部 374 项测试、生产编译及打包通过。官方域名不带密钥的额外连通检查返回网络超时，未将其误判为证书错误或真实账户验收通过；用户级/系统级变量未设置，未修改注册表或安装 CA。

## [0.6.27] - 2026-11-16

### 新增

- **个人 Coding Plan 套餐额度查询**（`src/providers/volcengine/api.ts`、`signing.ts`）：使用账户 AccessKey ID / Secret Access Key 对官方 GetCodingPlanUsage 发起 V4 签名只读请求，支持 5 小时、每周、订阅月已用百分比和服务端重置时间。模型 API Key 不再被误当作控制面查询凭据。
- **独立查询凭据配置**（`src/providers/volcengine/auth.ts`）：已有模型密钥时点击登录可选择连接 Coding Plan，密码式输入 AK/SK，先验证后原子保存至 SecretStorage；失败/取消不覆盖旧凭据。原模型密钥保留，退出只清理火山私有凭据。
- **套餐显示**（`src/types.ts`、Dashboard、状态栏）：增加可选月额度，percentOnly 模式不虚构请求次数；套餐查询错误可见，月重置时间不按固定 30 天推算，本地日志费用继续独立计算。

### 调整

- GLM 图标按最新要求改为 ⚡，火山保留 🌋；同步中英文提示、README 和设计文档。

### 验证

- 新查询、配置流程和图标回归先失败后通过；类型检查、全部 372 项测试、生产编译及 VSIX 打包通过。覆盖签名向量、三窗口解析、推理密钥隔离、异常和超时、凭据验证与取消、百分比/月额度显示。
- 当前使用响应夹具验证，未获取用户账户 AK/SK，尚未完成真实账户验收。首次在插件中配置会进行只读验证，不发起模型推理。

## [0.6.26] - 2026-11-16

### 修复

- **火山登录未弹出密钥输入框**（`src/providers/volcengine/auth.ts`、`index.ts`）：点击登录直接打开密码式 API Key 输入框，去除首尾空白后保存在 VS Code SecretStorage 的火山专用键；取消或空白保留旧密钥，重启可恢复。
- **火山私有退出**（`src/extension.ts`、`src/providers/base/types.ts`）：增加可选供应商退出接口，仅删除火山密钥；删除失败保留登录状态，不影响其他供应商凭据。
- 中英文成功提示明确仅保存密钥和刷新本地统计，当前不验证密钥、不查询套餐配额；同步设计文档、索引及 README。

### 验证

- 七项登录回归先失败后通过，覆盖安全输入、取消/空值、异常保护、凭据恢复、退出隔离及实际命令调用；类型检查、全部 361 项测试、生产编译和 VSIX 打包通过。

## [0.6.25] - 2026-11-16

### 修复

- **火山与官方 Kimi 费用混算**（`src/calc.ts`）：根据用户实际 Claude 日志，火山的 kimi-k2-8-preview / kimi-k2.8-preview、kimi-k3.1-pro / kimi-k3-1-pro 自动归火山；官方 k3.1-pro 和 kimi-for-coding 归 Kimi。保留命名空间和显式覆盖，官方原生 Kimi 不因规范化同名被移入火山，GLM 的 13:00 分界不变。
- **型号别名计价一致性**：定价键解析去除首尾空白及 [1m] 标记，使已配置的火山 K2.8 自定义费率正确应用。K2.8 未配置单价仍仅统计 Token，不伪造费用。
- 同步中英文费用说明、README 和设计文档。

### 验证

- 新增渠道与累计金额测试先失败后通过；覆盖重复 assistant 块去重、官方原生日志与独立费率，类型检查、全部 354 项测试、生产编译及 VSIX 打包通过。
- 对本机 13:00 后日志只读验证：火山四个型号各一条请求、官方两个型号各一条请求，均进入各自供应商，Claude 未吸收这些请求。

## [0.6.24] - 2026-11-16

### 新增

- **GLM 5.3 渠道切换时间**（`src/calc.ts`、`src/config.ts`、`src/providers/claude/localParser.ts`）：按用户确认的 `2026-11-16T13:00:00+08:00`，将此前裸名 GLM 5.3 系列记录归 GLM 官方，从该时刻起归火山。兼容 `glm-5.3-flash` / `glm-5-3-flash`，同一会话逐条分流；显式会话与命名空间优先，可通过配置修改或清空分界。
- 保留 0.6.23 的火山独立统计与定价、GLM `Ζ` / 火山 `🌋` 图标和旧统计清理；同步双语说明和设计文档。

### 验证

- 时间切换测试先失败后通过；类型检查、全部 351 项测试、生产编译和 VSIX 打包通过。覆盖精确边界、同会话切换、配置清空后缓存重算；本机日志只读检查确认分界前后均有记录。

## [0.6.23] - 2026-11-16

### 新增

- **火山供应商**（`src/providers/volcengine/`）：在 Dashboard 和状态栏独立统计 Claude 日志中的 Token 与人民币 API 等价费用；内置 GLM Flash、Kimi K3.1 Pro、DeepSeek v4.1 Flash Economy 单价，按每条记录的北京时间选择 DeepSeek 工作日峰谷费率。
- **同名模型分流**（`src/providers/claude/localParser.ts`、`src/calc.ts`）：支持 Claude 日志会话 ID 和完整模型名的供应商覆盖，保证同名 GLM 记录在火山/智谱之间独占归属；配置变化后自动重新解析缓存。原有裸 GLM/Kimi 归属保留，不能自动识别缺少渠道信息的历史请求。
- **费用范围说明**：K2.8 Preview 未验证到公开 API 单价，保留 Token 统计并提供独立自定义单价设置；中英 UI 和 README 明确费用缺项、缓存存储/套餐积分等限制及同名分流配置方法。

### 修复与调整

- **归属迁移后的旧统计**（`src/services/scheduler.ts`）：迁移后空扫描清除旧用量与费用，同时保留官方配额，避免界面残留重复统计。
- **供应商图标**：GLM 改为 `Ζ`（希腊大写 Zeta），火山使用 `🌋`。

### 验证

- 先新增火山测试并确认缺失实现失败；补充 Kimi 原定价键回归并确认修复前失败。类型检查、全部 350 项测试、生产编译及 VSIX 打包通过；同步设计文档、索引与中英文 README，保持 UTF-8/CRLF。

## [0.6.22] - 2026-11-09

### 修复

- **GLM 型号误套 Flash 低价**（`src/calc.ts`）：Flash / FlashX 必须是 GLM-5.3 版本后的完整型号后缀；命名空间含 flash 或未识别的 superflash/flashxy 后缀不再误触发低价，保留旗舰参考价。
- **日期测试跨午夜不稳定**（`test/clineSessions.test.ts`）：仅模拟 Date 到固定本地中午，避免运行时刻改变今日和 5h 测试的边界假设；真实文件 IO 不变。

### 验证

- 新增三个计价回归，修复前均失败；类型检查、全部 341 项测试、生产编译及 VSIX 打包通过。审查 Cline 会话解析、缓存分类、定价设置及显示标签，同步设计/测试文档，UTF-8、CRLF、DESIGN 引用检查通过。

## [0.6.21] - 2026-11-09

### 调整

- **精简 GLM 费用说明**（`src/i18n.ts`）：英文改为“API estimate only; Coding Plan uses weighted credits.”（8 个单词），中文同步改为“仅 API 估算；套餐按加权积分计量。”；同步 i18n 设计规范。

### 验证

- 类型检查、全部 338 项测试、生产编译和 VSIX 打包通过，保持 CRLF。

## [0.6.20] - 2026-11-09

### 调整

- **缩短费用标签**（`src/i18n.ts`、`src/presenters/dashboard.ts`）：将 GLM 的 API-equivalent cost (estimated) / API 等价费用（估算）长标签改为 Cost / 费用，窗口金额使用通用费用前缀，节省表头和金额显示空间；估算说明和计价逻辑不变。同步设计文档。

### 验证

- 类型检查、全部 338 项测试、生产编译和 VSIX 打包通过，保持 CRLF。

## [0.6.19] - 2026-11-09

### 修复

- **GLM 总费用使用占位费率导致低估**（`src/providers/glm/pricing.ts`、`index.ts`、`src/config.ts`、`src/calc.ts`）：按官方国内站标准 API 价区分 GLM-5.3、5.2、Flash、FlashX，替换固定 1/2/0.5 的输入/输出/缓存价。新增模型别名映射和 16 项私有费率设置，支持零费率及 customModels 覆盖，默认参考模型改为 GLM-5.3；未知型号暂使用该参考价，不声称是历史账单。
- **费用与套餐积分语义不清**（`src/presenters/dashboard.ts`、`statusBar.ts`、`src/i18n.ts`）：GLM 金额标注为“API 等价费用（估算）”，解释它不是 Coding Plan 实扣金额，套餐配额按加权积分计算，与人民币费用不成比例。

### 验证

- 类型检查、全部 338 项测试、生产编译及 VSIX 打包通过；新增 8 项模型定价与实际用量回归，同步文档并保持 CRLF。
- 同一份用户副本实际重扫：GLM-5.3 48 请求约 9.55924 元、Flash 一请求约 0.02547432 元，今日合计 API 等价估算 9.58471432 元；旧费率为 2.230329 元。缓存读取约占总 Token 的 95.6%，按独立缓存费率计价；不包含额外工具费、缓存存储时长费或特殊折扣，不代表用户账单扣款。

## [0.6.18] - 2026-11-09

### 修复

- **拷回的新版 Cline 用量未被统计**（`src/services/localUsageService.ts`、`src/calc.ts`）：新增 `.cline/data/sessions` 和 `.cline/sessions` 扫描，解析 `*.messages.json` 内逐请求 metrics，兼容模型字段与 SDK 嵌套格式。按原始消息时间聚合和保留，不使用文件拷贝时间；同一会话副本去重，不重复累计会话摘要。
- **缓存输入计数口径**：新版 Cline inputTokens 已包含缓存，拆分成互斥的未缓存输入、输出、缓存读和缓存写，避免重复计数；明确按消息模型归属 Kimi / GLM，隔离坏文件、未完成消息及非法记录。

### 新增

- **总 Token 与来源说明**（`src/services/historyService.ts`、`src/types.ts`、`src/presenters/dashboard.ts`、`src/presenters/statusBar.ts`、`src/i18n.ts`）：明细各时间页显示“总 Token（含缓存）”，输入项明确不含缓存；中英双语说明本机/拷回日志的统计范围，以及网站今日与配额窗口的区别。

### 验证

- 类型检查、全部 330 项测试、生产编译及 VSIX 打包通过；新增 8 项 Cline 会话回归，同步设计文档和索引，保持 CRLF。
- 实际只读重扫用户副本：Cline 48 请求、4,224,954 Token；合并 Claude 日志后今日共 49 请求、4,256,270 Token。相比用户提供的网站今日 4.32M，仍差约 6.4 万 Token，现有副本无法确认这部分来源；未修改用户日志或按网站总数补造记录。

## [0.6.17] - 2026-11-09

### 修复

- **GLM 保存密钥后仍无法查询配额**（`src/providers/glm/api.ts`、`auth.ts`、`index.ts`）：替换占位接口，接入智谱国内站个人 Coding Plan 只读查询；兼容 CREDIT_LIMIT 和 TOKENS_LIMIT 及 5h/周窗口。登录时先校验再保存，失败不覆盖旧密钥；显式输入的密钥优先于旧环境变量。查询不创建模型请求。
- **GLM 查询失败提示**（`src/i18n.ts`、`src/presenters/statusBar.ts`、`dashboard.ts`）：区分密钥失败、套餐缺失、HTTP 失败与网络异常；没有本地记录时也显示错误，避免持续转圈。有本地数据时继续显示统计与估算费用。
- **缺失周配额**（`src/calc.ts`、`src/types.ts`、`src/providers/base/types.ts`）：仅 5h 套餐不再显示虚假的周 0%；Dashboard 保留 7d 本地费用并标记周配额缺失，5h 绝对用量模式正常显示。

### 验证

- 类型检查、全部 322 项测试、生产编译及 VSIX 打包通过；新增 13 项回归，覆盖只读请求、解析、鉴权、限流、异常、超时、密钥优先级和界面诊断。同步设计、协议、i18n 规范及测试文档，保持 CRLF。
- 用户确认使用 bigmodel.cn；接口测试使用模拟响应，未持有或读取用户真实密钥，尚未完成真实账号与 VS Code 窗口验证。

## [0.6.16] - 2026-11-09

### 修复

- **GLM 登录入口**（`src/providers/glm/auth.ts`）：补齐模态指引、可手动访问的官方登录链接、浏览器打开按钮及 API Key 安全输入/保存；取消或保存失败不标记登录成功。远端配额接口尚未接入，明确提示本地统计仍可使用。
- **未登录保留本地统计**（`src/calc.ts`、`src/presenters/statusBar.ts`、`src/presenters/dashboard.ts`）：有本地数据时不再被登录分支遮挡；Token、请求数、费用及历史统计继续显示。缺失配额用红色警告标注，不显示虚假的 0%，恢复后回到正常配额展示。费用明确为本地估算。

### 新增

- **Kimi / GLM 的 Cline 用量**（`src/services/localUsageService.ts`）：在原有原生/Claude 日志之外扫描 Cline 独立目录及常见编辑器存储，按请求模型或任务模型时间线归属，保留输入、输出和缓存统计，支持去重、保留期与异常隔离；无法确认模型的记录跳过。

### 验证

- 类型检查、全部 309 项测试、生产编译及 VSIX 打包通过；新增 8 项离线展示、实际 WebView 渲染、GLM 登录及 Cline 扫描回归。核对本机 6 份 Cline 日志结构；尚未在真实 VS Code 窗口验证登录交互。同步设计文档及索引，保持 CRLF。

## [0.6.15] - 2026-11-09

### 修复

- **重装后状态栏仍不显示**（`src/presenters/statusBar.ts`）：各模型使用独立、稳定的状态栏 id，避免共用扩展级隐藏标识导致所有入口一起消失。新标识恢复默认可见性，之后独立保留各模型的显示偏好，不修改 VS Code 数据库。

### 验证

- 类型检查、全部 301 项测试、生产编译及 VSIX 打包通过；新增两项状态栏标识与隐藏隔离回归，修复前均失败。同步设计与测试文档，保持 CRLF。

## [0.6.14] - 2026-11-09

### 修复

- **未登录模型先显示本地记录**（`src/services/scheduler.ts`）：长刷新先发布本地日志统计，再等待认证和官方配额；官方结果到达后按正确窗口重新聚合。本地首次扫描失败仍继续请求官方数据。
- **失败重试与停止保护**：记录长刷新尝试时间，避免异常触发零延迟重试；异常、超时和停止均清除等待状态。停止后丢弃长短刷新中的迟到结果，防止取消勾选后继续回填状态。

### 验证

- 类型检查、全部 299 项测试、生产编译及 VSIX 打包通过；新增 8 项回归，覆盖认证/API 等待时本地历史显示、异常重试、超时、停止与多模型切换。同步设计及测试文档，保持 CRLF。
- 本机日志记录 2026-11-09 11:16:11 扩展宿主意外退出，但未提供直接崩溃堆栈；本次修复已确认的加载和调度缺陷，实际宿主退出是否消除仍需安装后复测。

## [0.6.13] - 2026-11-06

### 修复

- **仪表盘按钮换行**（`src/presenters/dashboard.ts`）：模型选择区独占一行，从 🏠️ 登录按钮开始的操作按钮另起一行。同步仪表盘设计文档。

### 验证

- 类型检查、全部 291 项测试、生产编译及 VSIX 打包通过；源文件保持 CRLF。

## [0.6.12] - 2026-11-06

### 变更

- **仪表盘按钮图标**（`src/presenters/dashboard.ts`、`src/i18n.ts`）：登录 / 重新连接按钮显示 🏠️，费用 / 百分比切换按钮显示 🔣；保留原文字作为悬停提示和无障碍标签，中英双语一致，点击行为不变。同步仪表盘设计文档。

### 验证

- 类型检查、全部 291 项测试、生产编译及 VSIX 打包通过；源文件保持 CRLF。

## [0.6.11] - 2026-11-05

### 修复

- **COST CURVE 自动切换当前窗口**（`src/presenters/dashboard.ts`）：查看当前窗口时，新 5h / 7d 窗口随 options 刷新自动选中，跨日同步日期和 Hour。手动选择历史窗口时保持选择，选回当前窗口后恢复跟随；历史选择失效时回退到最新窗口。
- **下拉事件引用旧列表**：每次渲染更新 change 处理器，日期切换同时同步窗口选择，避免新窗口无法请求或下一次刷新恢复旧选择。

### 验证

- 类型检查、全部 291 项测试、生产编译及 VSIX 打包通过；新增 6 项 WebView 窗口选择回归，其中 4 项在修复前失败。同步仪表盘与测试设计文档，源文件保持 CRLF；实际 VS Code 长时间跨窗效果待安装验证。

## [0.6.10] - 2026-11-05

### 修复

- **Claude Code 中使用 Kimi/GLM 的用量归属**（`src/calc.ts`、`src/providers/claude/localParser.ts`、`src/providers/kimi/localParser.ts`、`src/providers/glm/index.ts`）：按日志显式模型名称分流，Kimi 合并原生和 Claude 会话，GLM 接入 Claude 本地日志，避免计入 Claude。支持命名空间、大小写及子代理目录，保留 Token 四分类，按请求标识去重，联动缓存失效与数据保留天数。
- **统计范围说明**：无法识别隐藏为 Claude 名称的代理模型；GLM 费用沿用现有估算费率，官方额度 API 尚未实现。

### 验证

- 类型检查、全部 285 项测试、生产编译与 VSIX 打包通过；新增 6 项跨模型日志回归，覆盖归属、子代理、去重、保留天数、异常日志、缓存和 Kimi 合并计价。同步本地估算、Provider、测试设计及文档索引；源文件保持 CRLF。

## [0.6.9] - 2026-11-02

### 修复

- **仪表盘刷新时曲线消失后重绘**（`src/presenters/dashboard.ts`）：同一 5h/7d 窗口刷新期间保留已有曲线，150ms pending 仅在切换到其他窗口时清空旧数据；费用曲线和 Token/费用柱状图只在创建实例前初始化 canvas 高度，避免数据刷新时清空画布或覆盖高 DPI 分辨率；高度比例配置变化时通过 Chart.js 的 aspectRatio/resize 更新，保留配置即时生效行为。

### 验证

- 类型检查、全部 279 项测试、生产编译及 VSIX 打包通过；新增 8 项 WebView 图表回归测试，覆盖同窗口延迟响应、实例复用、高 DPI 画布、跨窗口清空、及时响应取消清空及高度比例配置更新。同步仪表盘和测试设计文档；实际 VS Code 视觉效果待验证。

## [0.6.8] - 2026-10-28

### 修复

- **手动刷新并发覆盖**（`src/services/scheduler.ts`）：长短 tick 串行执行，请求中的重复手动刷新合并为一个待执行刷新，并在上一任务结束后失效 API 缓存。超时后等待底层任务真正结束，防止迟到响应覆盖新状态；完成或停止时清理 watchdog。
- **旧缓存缺少过期提示**（`src/store.ts`、`src/calc.ts`）：从缓存原 fetchedAt 恢复成功时间，支持时间戳 0；缺失时间的缓存按过期处理。
- **短周期 Token 数据滞后**（`src/services/scheduler.ts`）：补齐今日及本周期输出、缓存读取和缓存创建 Token，状态栏悬停详情与仪表盘同步更新。

### 验证

- 类型检查、全部 271 项测试、生产编译及 VSIX 打包通过；新增刷新合并、长短 tick 排队、超时后不重入、失败恢复、停止与定时器清理、缓存时间边界回归，并强化短周期字段替换测试。同步调度器、Store、本地估算及测试设计文档。

## [0.6.7] - 2026-10-28

### 修复

- **Kimi 交互时状态栏仍显示 💤**（`src/calc.ts`、`src/presenters/statusBar.ts`）：原先固定两分钟即标记 API 数据过期，短于默认五分钟轮询周期。改为按当前刷新间隔加两分钟宽限判定，普通显示与动画使用相同规则。💤 表示配额快照过期，本地交互不会修改 API 成功时间。

### 验证

- 类型检查、全部 264 项测试、生产编译与 VSIX 打包通过；新增默认轮询周期、自定义周期和超时边界回归测试，同步状态栏、本地估算与测试设计文档。

## [0.6.6] - 2026-10-26

### 修复

- **Codex 提前重置后仍显示旧用量**（`src/providers/codex/api.ts`、`src/calc.ts`、`src/services/cacheService.ts`）：用量改用只读 GET `/wham/usage`，替代无法稳定返回限额头的模型请求。支持每周单窗口与双窗口，区分合法 0 和无效响应；账号 ID 读取移入 CacheService，错误提示中英双语。
- **旧估算和缓存覆盖新额度**（`src/services/scheduler.ts`）：官方用量下降或重置时间改变后舍弃旧平滑值并重新校准；官方归零且无有效系数时，短周期保持 0。Codex 已有权威数据时，断网不能再用旧会话限额或旧磁盘缓存覆盖它。
- **保留历史费用**：提前重置只同步额度与校准，不删除实际 Token、COST 或历史明细。

### 验证

- 类型检查、全部 261 项测试、生产编译与 VSIX 打包通过；覆盖 90→0、短周期保持清零、旧会话/旧缓存拒绝覆盖、窗口改变及异常响应。
- 实际只读查询返回 HTTP 200 并识别到当前账号的周窗口；未调用任何充值、额度重置或模型生成操作。同步 Provider、Scheduler、CacheService、本地估算、i18n 和测试设计文档。

## [0.6.5] - 2026-10-26

### 修复

- **Kimi Code 登录复用**（`src/providers/kimi/auth.ts`、`src/services/cacheService.ts`）：新增读取新版 `~/.kimi-code/credentials/kimi-code.json`，兼容旧版 `~/.kimi`、KIMI_CODE_HOME 和 KIMI_SHARE_DIR；共享有效登录优先于私有旧缓存，兼容秒/毫秒有效期并跟随官方客户端 token 更新。只读官方凭据，不复制共享 refresh token 或改写官方登录文件。
- **登录入口与反馈**（`src/presenters/dashboard.ts`、`src/presenters/statusBar.ts`、`src/i18n.ts`）：增加仪表盘“登录 / 重新连接”按钮，缺失凭据的 tooltip 提供所属模型的登录链接；连接、复用、验证码、浏览器失败、轮询异常、超时与成功均有中英文反馈。
- **登录后立即刷新**（`src/extension.ts`）：成功后立即刷新所属模型用量；浏览器授权在 Provider 选择队列外等待，不阻塞模型切换和 checkbox；网络刷新失败保留插件私有登录，避免临时网络问题清空凭据。

### 验证

- 新增凭据目录、token 更新、坏字段/过期回退、浏览器授权成功/失败及 UI 登录命令回归测试；类型检查、全部 255 项测试、生产编译和 VSIX 打包通过。授权网络测试使用模拟请求，未执行真实账号浏览器授权。
- 同步 Provider、配置/状态栏、Dashboard、编码规范、测试设计与文档索引。

## [0.6.4] - 2026-10-26

### 修复

- **无勾选模型时状态栏入口消失**（`src/config.ts`、`src/calc.ts`、`package.json`）：首次启动、空配置、旧 globalState 空数组或无有效 Provider 时默认勾选 Kimi；取消最后一个勾选项时自动恢复 Kimi。保留已有有效多选，不依赖当前仪表盘模型。
- **选择读取与保存一致**：通过纯函数 `normalizeStatusBarProviders()` 过滤未知 ID、去重并处理空选择；配置与降级存储均保存归一化结果。设置默认值及中英文说明同步更新。

### 验证

- 类型检查、全部 244 项测试、生产编译和 VSIX 打包通过；覆盖首次启动创建 Kimi 状态栏入口、空选择回退、多选保留及降级持久化。同步配置、Dashboard、本地估算与测试设计文档。

## [0.6.3] - 2026-10-25

### 修复

- **Codex 悬停详情隐藏五小时数据**（`src/presenters/statusBar.ts`）：无五小时限额时，隐藏五小时额度、重置时间及本地用量行，保留今日和每周用量；中英文行为一致。
- **周额度账号的本地 COST 统计边界**（`src/calc.ts`、`src/services/scheduler.ts`、`src/presenters/dashboard.ts`）：五小时成本分析使用最近五小时，修复虚构未来重置点导致已有历史记录被排除、COST 仍显示零值的问题，并兼容旧缓存锚点。

### 验证

- 新增 4 项回归测试；类型检查、全部 242 项测试、生产编译及 VSIX 打包通过。同步本地估算、Scheduler、状态栏、Dashboard 与测试设计文档。

## [0.6.2] - 2026-10-25

### 修复

- **Codex Pro 每周单窗口**（`src/calc.ts`、`src/providers/codex/api.ts`、`src/services/scheduler.ts`）：按窗口时长映射限额，修复 primary=10080 被误认为五小时、每周使用率错误显示为零的问题；兼容 Plus 双窗口及无时长旧记录。
- **隐藏不存在的五小时额度**（`src/presenters/dashboard.ts`、`src/presenters/statusBar.ts`）：每周单窗口账号的仪表盘 Current Usage、状态栏及额度 tooltip 只显示每周额度。
- **COST 实时刷新**（`src/services/scheduler.ts`）：短周期扫描同步更新已计价明细，修复新用量已扫描但统计卡片、曲线及明细仍停留在初始零值或旧数据的问题。COST 为本地 Token 用量按模型单价估算，不代表套餐账单。

### 验证

- 新增 8 项回归测试；类型检查、全部 238 项测试、生产编译和 VSIX 打包通过；同步设计文档。

## [0.6.1] - 2026-10-25

### 修复

- **模型 checkbox 不能勾选/多选**（`src/config.ts`、`src/presenters/dashboard.ts`、`src/extension.ts`）：实际 VS Code 日志显示 `statusBar.providers` 配置尚未注册，导致保存失败后选择被重置。增加 globalState 持久化降级路径，支持多选、全部取消及重启恢复；正常配置写入恢复后清理降级数据。
- **降级保存后状态栏未更新**：checkbox 保存成功后显式执行内部 `syncStatusBars` 命令，按既有串行队列更新选中模型，避免依赖不存在的配置变更事件；点击名称继续只负责切换仪表盘。

### 验证

- 新增实际未注册配置错误、状态栏实例更新、选择保留/全部取消、降级持久化恢复、正常写入后迁移清理及双重保存失败的回归测试；类型检查及全部 230 项测试通过，生产编译、VSIX 打包成功。
- 同步仪表盘与配置设计文档。

## [0.6.0] - 2026-10-25

### 新增

- **多模型状态栏选择**（`src/presenters/dashboard.ts`、`src/config.ts`、`package.json`）：仪表盘第一行平铺 Codex、Kimi、Claude、GLM、Cursor，每个名称前提供独立 checkbox；勾选控制状态栏显示，点击名称切换对应仪表盘。勾选结果保存到 `statusBar.providers`，支持多选、全部隐藏和跨窗口同步。
- **独立后台监控**（`src/extension.ts`）：每个 Provider 使用独立 Store、缓存、本地用量、历史与 Scheduler；已选模型及当前查看模型持续更新，后台模型刷新不会覆盖当前仪表盘。退出时按 Provider 持久化历史与窗口锚点。

### 修改

- **每个模型一个状态栏 cell**（`src/presenters/statusBar.ts`、`src/calc.ts`）：合并周使用率与 5h 使用率，例如 `$(openai) Codex:4.12% | 5️⃣ 5.32%`。整项颜色由周剩余额度决定；保留详情 tooltip、绝对值模式、来源提示和更新动画。
- **点击与详情操作绑定模型**：左键打开所属模型仪表盘，tooltip 的刷新、登录、详情操作携带对应 Provider 参数。切换仪表盘解除旧 Store 订阅；连续 checkbox 更新串行保存，防止勾选丢失。
- **配置隔离**（`src/config.ts`、`src/providers/*/pricing.ts`）：后台计价显式使用所属 Provider 私有配置，自动货币跟随该 Provider，保留用户自定义货币覆盖；区分未设置选择和显式空数组。

### 文档与验证

- 同步仪表盘、运行实例、Provider、本地估算及双语编码规范；记录多实例内存估算与 GLM/Cursor 现有占位能力。
- 新增单 cell、配色边界、双窗口文本、多 Provider 数据隔离、快速多选/全部取消、旧订阅解除和 WebView JavaScript 语法回归测试；类型检查及全部 227 项测试通过，生产编译和 VSIX 打包成功。

## [0.5.35] - 2026-10-25

### 新增

- **Claude 新模型定价**：Fable/Mythos 5.1、Sonnet 5/5.5、Haiku 5.5 独立计价，保留旧模型费率；Mythos 5 复用 Fable 5 的同价配置。
- **Codex 新模型定价**：GPT-6.1 Sol（$2/$10，缓存命中 $0.10）与 GPT-5.6 Sol（$4/$20，缓存命中 $0.40），避免落入旧模型价格；GPT-6 Sol 仍使用 $0.20 缓存命中价。
- **Kimi 新模型定价**：K3.1 Pro（¥13/¥68）、Highspeed（¥26/¥136），K2.7 Code（¥6.5/¥27）、Highspeed（¥13/¥54），分别配置缓存费率；兼容 Kimi Code 模型前缀别名。

### 修复

- **模型版本匹配**（`src/calc.ts`、`src/providers/kimi/pricing.ts`）：优先匹配具体版本并防止数字前缀误匹配，Kimi Provider 与配置共享映射；保留自定义价格和 Provider 配置优先级。
- **定价来源**（`src/config.ts`、`package.json`）：官方核验日期更新为 2026-10-25，Codex/Kimi 链接指向 API 定价；新增设置说明同时包含中英文。同步锁文件版本。

### 文档与验证

- 同步 Provider、本地估算、配置设计和索引，记录官方来源及标准费率适用范围：Haiku 5.5 默认使用输入 ≤100K 档，长上下文、缓存时长及处理档位暂不自动选价；API 等价成本不代表订阅实付费用。
- 新增 24 项定价回归测试，覆盖实际注册配置默认值、费用合计、版本边界、别名和零值/自定义覆盖；类型检查及全部 218 项测试通过，生产编译与 VSIX 打包成功。

## [0.5.34] - 2026-09-24

### 新增

- **Claude Opus 5.5 定价**（`src/providers/claude/pricing.ts`、`package.json`）：$4 / $20 每百万 token，cache read $0.20、cache write $5.00；`claude-opus-5-5` 独立计价，不再按 Opus 5 的 $5 / $25 计算。
- **GPT-6 定价（Codex）**（`package.json`）：gpt-6-astra $10 / $50（cache $1 / $12.5）、gpt-6-sol $2 / $10（cache $0.2 / $2.5）、gpt-6-luna $0.1 / $0.5（cache $0.01 / $0.125）；裸 `gpt-6` 按 Astra 计价。暂未区分 >272K 长上下文档位。
- 官方定价日期更新为 2026-09-24。

### 重构

- **模型名→定价配置键映射抽取为纯函数** `pricingModelKey()`（`src/calc.ts`），`ConfigService.getPricing()` 与 Claude Provider 共用。

### 测试

- **`pricingModelKey` 映射覆盖**（`test/calc.test.ts`）：Opus 5.5 与 Opus 5/4.8 区分、GPT-6 三档及默认档、Kimi 与其他模型兼容。

## [0.5.33] - 2026-09-07

### 修复

- **Claude 下 Fable 5 进度条再次消失**（`src/presenters/dashboard.ts`）：Fable 行现在由 Claude Provider 身份决定并固定显示，HTML 首屏也直接可见；scoped 权威数据暂不可用时显示 `0%`，不再因字段缺失、鉴权、限流或 Webview 消息时序隐藏整行。
- **Fable 部分 usage 响应被整体丢弃**（`src/providers/claude/api.ts`）：当 OAuth usage 只有 `weekly_scoped`、缺少 session/weekly_all 时，将 Fable 部分结果与 Messages headers 的总额度合并。
- **Fable scoped 字段兼容与限流修复**（`src/providers/claude/api.ts`）：模型标识兼容 model display name/id 和 limit label/name，百分比兼容 `percent`/`utilization`；OAuth usage User-Agent 改为 `claude-code/<version>` 形式；`Retry-After: 0` 改用默认 5 分钟退避。

### 测试

- **Fable 可见性与响应变体回归覆盖**（`test/claudeApi.test.ts`、`test/dashboard.test.ts`）：覆盖 Claude 无 scoped 数据时固定显示、Fable-only 响应合并、字段变体、User-Agent 和零值 Retry-After。

## [0.5.32] - 2026-09-07

### 修复

- **Fable 5 重置后未清零且进度条消失**（`src/calc.ts`、`src/presenters/dashboard.ts`、`src/services/scheduler.ts`）：已知 Fable 窗口到达重置时间后立即显示 `0%`；后续 API 暂时省略模型级字段时保留进度条并将重置时间推进到下一 7d 周期，新权威数据返回后正常覆盖。
- **重置时刻边界未推进周期**（`src/calc.ts`）：`resetAt` 恰好等于当前时间时现在会严格推进一个完整周期，不再停留在已经到达的重置点。

### 测试

- **Fable 重置状态回归覆盖**（`test/calc.test.ts`、`test/dashboard.test.ts`、`test/scheduler.test.ts`）：覆盖重置后百分比清零、进度条持续显示、API 字段缺失时保留额度，以及精确重置时刻的下一周期计算。

## [0.5.31] - 2026-09-07

### 修复

- **Claude Fable 5 空值误判**（`src/providers/claude/api.ts`）：`null`、空字符串等占位百分比不再被转换成 `0%`，共享窗口会继续使用 `limits[]` fallback，Fable 占位额度不会生成虚假进度条。
- **Claude 手动刷新仍返回旧数据**（`src/services/scheduler.ts`、`src/providers/base/types.ts`）：`force()` 现在会使 Provider 成功响应缓存失效，下一次 long tick 重新获取 usage；服务端限流退避仍然有效。
- **Claude usage 429 重复请求**（`src/providers/claude/api.ts`）：解析 `Retry-After` 秒数或 HTTP 日期，缺失时默认退避 5 分钟，退避期间直接走 Messages fallback。
- **Claude API Key 鉴权路径错误**（`src/providers/claude/auth.ts`、`src/providers/claude/api.ts`）：显式传递凭据类型；API Key 跳过 OAuth-only usage endpoint，并使用 `x-api-key` 请求 Messages API，OAuth 继续使用 Bearer 与 beta header。

### 测试

- **Claude 刷新、限流和凭据回归覆盖**（`test/claudeApi.test.ts`、`test/scheduler.test.ts`）：覆盖空值 fallback、Fable 空额度、显式缓存失效、429 退避、API Key header 分流和手动刷新缓存失效。

## [0.5.30] - 2026-09-06

### 修复

- **Claude Fable 5 进度条不显示**（`src/providers/claude/api.ts`、`src/services/scheduler.ts`）：改为优先读取 `GET /api/oauth/usage` 的 Fable `weekly_scoped` 配额，并加入 5 分钟缓存；OAuth usage 不可用时保留 Messages header 回退，并沿用尚未重置的最后有效 Fable 窗口。
- **VSIX 误包含本地用量 CSV**（`.vscodeignore`）：排除整个 `bin/**`，防止导出的 usage、quota 和 estimator CSV 被打进发布包。

### 测试

- **Claude API 与 Dashboard 回归覆盖**（`test/claudeApi.test.ts`、`test/dashboard.test.ts`）：覆盖 OAuth usage 解析、缓存、fallback，以及 Fable 进度条的 Provider 条件和排列位置。

## [0.5.29] - 2026-09-06

### 新增

- **Claude Fable 5 独立 7d 用量进度条**（`src/providers/claude/api.ts`、`src/presenters/dashboard.ts`）：解析 `anthropic-ratelimit-unified-7d_oi-utilization/reset`，并在 Current Usage 的总 7d 进度条下显示 Fable 5 百分比与重置时间；仅 Claude 且 API 返回该模型级额度时显示。
- **Fable 配额解析回归测试**（`test/claudeApi.test.ts`）：覆盖正常解析、字段缺失和百分比边界钳制。

## [0.5.28] - 2026-07-17

### 新增

- **Kimi k3.0 支持（按模型区分用量与定价）**：
  - **新 session 路径**：k3.0（Kimi Code）session 已迁移至 `~/.kimi-code/sessions/wd_<项目>_<hash>/<session-id>/agents/main/wire.jsonl`。`KimiLocalParser` 改为递归扫描 `~/.kimi-code/sessions` 与旧路径 `~/.kimi/sessions` 两个位置，旧 k2.6 数据继续只读兼容，互不重复计数。
  - **新用量格式**：解析 k3.0 的 `usage.record` 事件（`usage.{inputOther,output,inputCacheRead,inputCacheCreation}`，毫秒时间戳 `time`，仅统计 `usageScope: 'turn'`），旧 `StatusUpdate` 格式保持兼容。
  - **模型区分**：`model` 字段（如 `kimi-code/k3`）经 `normalizeKimiModel()` 归一化为 `kimi-k3`，Dashboard 的"模型使用量"与按模型图表自动分开展示 k3 / k2.6；无 model 字段的旧格式条目回退 `kimi-k2.6`，历史成本不受影响。
  - **k3 官方定价**（Kimi 开放平台 2026-07-16 公示）：input ¥20 / output ¥100 / cacheRead ¥2 / cacheWrite ¥20 每百万 token；k2.6 价格不变。`KimiPricingProvider` 按模型族分派定价（与 Claude 同构），新增设置项 `aiStatusHub.pricing.kimi.models.k3.*` 可自定义。

## [0.5.27] - 2026-06-11

### 修复

- **Claude/Kimi 模型单价读取失效（成本计算偏低约 60%）**：`config.getPricing()` 生成的设置 key 为全小写（`claudeopus` 等），与 package.json 注册的驼峰 key（`claudeOpus`/`claudeSonnet`/`claudeHaiku`）及 Kimi 的 `k2_6` 不一致。VS Code 配置读取大小写敏感，导致注册默认值和用户自定义值都读不到，全部回退到通用兜底价（input $2 / output $10 / cacheWrite $2）。例如 `claude-opus-4-8` 实际应按 $5/$25/$6.25 计费。现已统一为与注册名一致的 key，计算公式本身无误。

### 新增

- **Claude Fable 5 定价**：新增 `aiStatusHub.pricing.models.claudeFable.*` 设置与内置默认价（input $10 / output $50 / cacheRead $1 / cacheWrite $12.5 每百万 token），模型名含 `fable` 时自动匹配。
- **用户自定义模型价格**：新增 `aiStatusHub.pricing.customModels` 设置（设置页原生"添加项"按钮 + 键/值输入框）。键为模型名关键词（子串匹配，不区分大小写），值为 `input,output,cacheRead,cacheWrite`（USD/百万 token，兼容中文逗号），如 `10,50,1,12.5`。优先级高于内置模型价格，可用于覆盖任意模型单价。解析逻辑为 `calc.parseCustomPricing()` 纯函数，非法输入安全忽略。

### 改进

- **Official Pricing 链接更新**：Claude provider 的官方定价页改为 `https://platform.claude.com/docs/en/about-claude/pricing`（原 anthropic.com/pricing），`pricing.officialDate` 默认值更新为 `2026-06-11`。

## [0.5.26] - 2026-06-11

### 改进

- **Claude token 良性过期不再红色报警（优雅降级显示）**：长时间不使用 Claude Code 时 OAuth token 会过期（token 只在使用 Claude Code 时刷新），此前状态栏会被红色 `auth expired` 全占显示并隐藏所有用量信息——即使本地估算/缓存数据完全可用。现在：
  - 鉴权错误经 `calc.resolveAuthDisplayMode()` 三态判定：有缓存 quota 或本地估算数据时进入 **degraded** 模式——状态栏照常显示用量百分比，附加 🔐 指示器，无红色背景，5h 窗口项保持可见；tooltip 顶部显示警告条"令牌已过期，使用一次 Claude Code 后会自动恢复，或点击重新登录"（含登录链接），下方照常显示用量表格。
  - 完全无数据时（**blocked**）才保留红色 `auth expired/failed` 全占显示，且该分支现在也会更新 tooltip（修复旧 tooltip 残留问题）并附登录链接。
  - `missing`（从未登录）行为不变。
  - 状态栏指示器（💤 stale / 🌐 api / ⛓️‍💥 local / 🔐 auth degraded）统一收编到 `calc.buildIndicatorSuffix()` 纯函数，消除 statusBar.ts 中两处重复内联计算，动画期间指示器同步生效。
  - 新增 i18n key：`tooltip.authDegraded`、`tooltip.signInAction`（中英双语）。

## [0.5.25] - 2026-05-18

### 修复

- **Claude 空闲后状态栏变红、数据无法更新**：
  - `ClaudeAuthProvider` 检测到 OAuth token 过期时，**不再直接阻止 API 调用**，而是仍然返回 token 让 API 去验证。这样当 Claude Code VS Code 扩展在后台静默刷新 token 后，ai-status-hub 下一次 tick 就能自动恢复，无需用户手动触发。
  - `Scheduler` 在 API 返回 401 (`authFailed`) 时，现在会调用 `authService.invalidate()` 清除缓存的 token，确保下次 `resolveToken()` 重新读取凭证文件，与 Claude Code 的自动刷新机制配合。

## [0.5.24] - 2026-05-18

### 修复

- **Claude 状态栏显示 "sign in" 但 Claude Code 已登录**：`ClaudeAuthProvider` 现在支持多种凭证来源：
  1. 优先读取 `ANTHROPIC_API_KEY` 环境变量（与 Claude Code CLI 行为一致）
  2. 支持 `CLAUDE_CONFIG_DIR` 环境变量覆盖凭证路径
  3. 回退到默认路径 `~/.claude/.credentials.json`
- **OAuth token 过期与缺失状态混淆**：新增 `IAuthProvider.getAuthStatus()` 可选方法，`ClaudeAuthProvider` 现在能区分 token `expired`（凭证文件存在但 token 过期）和 `missing`（凭证文件不存在），状态栏会显示更准确的 `auth expired` 而非 `sign in`。
- **增强 Claude 认证诊断日志**：日志现在记录完整的凭证路径和失败分类（`ENOENT` / 空 token / 已过期）。

## [0.5.23] - 2026-05-18

### 修复

- **Claude/Kimi 网络异常时 scheduler 彻底停止**：Claude 和 Kimi 的 `fetch` 调用**没有超时控制**，网络半开连接或代理异常时请求会无限 hang 住，导致 `scheduler.tick()` 永远不会完成，timer 无法重新调度。现在两个 provider 均增加了 `AbortController` + **30 秒超时**，超时后返回 `networkError`，UI 会正确显示断网状态。
- **scheduler tick 无兜底保护**：即使 fetch 有了超时，作为调度器核心循环，`tick()` 现在使用 `Promise.race` 增加了**整 tick 60 秒兜底超时**，确保任何不可预知的 async 操作 hang 住时，`schedule()` 仍然会被调用，scheduler 不会彻底死亡。

## [0.5.22] - 2026-05-18

### 修复

- **长周期刷新 401 后 UI 无反馈且时间持续增加**：`API_ERROR` reducer 现在会更新 `lastFetchAt`（记录尝试时间），Dashboard 刷新按钮的计时器会在每次请求后归零重新计数，不再无限累加。
- **API 401 后错误信息被缓存覆盖**：`CACHE_LOADED` reducer 不再无条件清除 `error`，避免 API 认证失败后恢复缓存数据时隐藏错误提示。
- **认证过期状态无 UI 提示**：`authStatus === 'expired'`（由 401 触发）现在会被状态栏和 tooltip 正确识别，显示 `auth expired` 红色警告，并提供重新登录入口。
- **手动刷新"没反应"感知问题**：`scheduler.force()` 增加执行日志，便于在 Output 面板确认强制刷新已触发。

## [0.5.21] - 2026-05-18

### 修复

- **Claude 切换后仍显示 local-only 断网图标**：`ClaudeApiProvider` 现在优先使用 VS Code 内置的**原生 `fetch`**（Node.js 18+），回退到 `node-fetch`。原生 `fetch` 与 `claude-status` 参考工程一致，可避免 `node-fetch` 在特定网络/代理环境下的请求失败问题。
- **Claude 重置时间浮点精度丢失**：`parseResetInSeconds()` 中 `nowSec` 改为 `Math.floor(Date.now() / 1000)` 整数秒，并对绝对秒级时间戳的差值使用 `Math.round()`，防止当 reset 时间戳刚好略小于浮点 `nowSec` 时被错误截断为 0。
- **Anthropic 退役模型导致 Claude 404**：`claude-3-haiku-20240307` 已于 2026-04-20 被 Anthropic 正式退役，API 调用返回 `not_found_error`。probe 请求模型更换为当前可用的 **`claude-haiku-4-5-20251001`**。
- **未安装 Claude Code 时无法切换 provider**：当 `authStatus === 'missing'` 时，状态栏点击命令从 `aiStatusHub.signIn` 改为 `aiStatusHub.showDashboard`，确保用户总能打开 Dashboard 切换回其他 provider。
- **Claude 登录流程在未安装时卡住**：`ClaudeAuthProvider.startLoginFlow()` 现在会先检测系统是否安装了 `claude` 命令（`which claude` / `where claude`）。未安装时直接提示用户并提供 **Open Dashboard** 按钮，避免打开终端执行不存在的命令并轮询 120 秒。
- **增强 API 失败诊断日志**：`scheduler.ts` 的 `doLongTick()` 现在会在 token 缺失、API 异常、API 返回错误时分别输出日志，便于通过 Output 面板定位问题。

## [0.5.20] - 2026-05-17

### 修复

- **Claude 额度恢复后仍显示断线**：`API_SUCCESS` reducer 现在会在 `authStatus` 为 `'failed'` 或 `'expired'` 时主动恢复为 `'authenticated'`，避免额度耗尽导致的 403 错误永久锁定认证状态。
- **Tooltip 认证失败提示与状态栏不一致**：`StatusBarPresenter.buildTooltip()` 现在和 `render()` 保持一致，仅在 `state.error && state.authStatus === 'failed'` 时才显示 auth failed，避免 API 恢复后 tooltip 仍显示旧错误。
- **Claude `windowResetAt` 解析健壮性**：新增 `parseResetInSeconds()`，支持 Unix epoch（秒/毫秒）、ISO 8601 字符串和相对秒数四种格式，防止因 header 格式差异导致 `windowResetAt` 被错误设为当前时间、进而使窗口百分比始终归零。

## [0.5.19] - 2026-05-17

### 修复

- **Claude 点击 login 无反应**：`ClaudeAuthProvider` 新增 `startLoginFlow()`，点击状态栏 "sign in" 后会自动打开 VS Code 集成终端并执行 `claude login`，同时轮询检测登录凭证（最多 120 秒），完成后自动刷新状态栏与 Dashboard。
- **Claude Dashboard provider 标签错误**：`buildKimiUsageData` 中 `providerType` 不再硬编码为 `'openai'`，改为使用当前 `activeProvider`，Pricing & Settings 区域会正确显示 `claude`。
- **Claude 今日 Token 明细始终为 0**：`tokensOutDay` / `tokensCacheReadDay` / `tokensCacheCreateDay` 改为从 `localEstimate` 的 `tokensOutToday` / `tokensCacheReadToday` / `tokensCacheCreateToday` 读取，不再固定为 0。
- **Claude 过期 token 缓存未清除**：`resolveToken()` 检测到 token 过期时现在会同步清空 `cachedToken`，避免后续调用错误返回已过期凭证。

## [0.5.18] - 2026-05-16

### 修复

- **Dashboard Memory Usage 显示 stale 数据**：`LocalUsageService.aggregateFromProvider()` 返回的 `usageEntries` 未按时间戳排序，导致 Dashboard 的 `slice(-maxRows)` 取到的末尾片段可能不是最新数据。现已在聚合完成后统一按时间升序排列，Dashboard 和 CSV 导出均会正确显示最新记录。

## [0.5.17] - 2026-05-16

### 改进

- **Memory Usage 详情按时间倒序排列**：Dashboard 中 `Store.estHistory` 展开后的表格与 CSV 导出统一按**从新到旧**排列；`Store.usageEntries` CSV 导出也同步改为倒序，与表格显示保持一致。

## [0.5.16] - 2026-05-16

### 修复

- **Kimi 鉴权失败时状态栏卡住**：当 `resolveToken()` 返回 undefined（OAuth refresh 失败后凭证被清除或网络不通），`scheduler` 会 dispatch `AUTH_STATUS: 'missing'`，状态栏立即显示 `$(key) sign in` 登录提示，点击可跳转网页鉴权，不再一直转圈。
- **UI 标签优化**：状态栏 tooltip 和 Dashboard 的 5h/7d 重置时间前统一添加 "Reset time:" / "重置时间：" 前缀，提升可读性。

## [0.5.15] - 2026-05-15

### 修复

- **统一 5h / 7d 官方窗口起点**：新增 provider 隔离的窗口锚点，Dashboard、Detailed Usage、Token usage heatmap、Cost Curve 和本地估算统一使用同一组 `window5hStartMs` / `window7dStartMs`。
- **修复 Claude API 用量耗尽后的 7d 曲线空白**：API 失败时按「内存锚点 → 磁盘锚点 → 当前时间回推周期」恢复窗口，Claude JSONL 没有官方窗口起点时仍能用本地数据展示 7d 曲线。

### 改进

- **窗口锚点持久化**：`CacheService` 新增 `readWindowAnchors` / `writeWindowAnchors`，使用 `ai-status-hub-window-anchors-v1` schema 保存 5h/7d reset 与 start 元信息，并在插件退出时写盘。
- **发版测试覆盖**：新增 CacheService、Store、Scheduler、HistoryService 测试，覆盖锚点读写、登出清空、API 成功、磁盘恢复、fallback 与 Claude 无本地 rate_limits 场景。

## [0.5.14] - 2026-05-15

### 修复

- **修复 Claude API 失败时 7d Cost Curve 为空**：`getCostCurveOptions` 现在复用 Dashboard 的 5h/7d reset 推算，且 WebView 在 options 刷新后会将无效选择回退到第一个有效窗口，避免 quota 用尽/缓存恢复期间 7d 曲线请求落到空窗口。
- **隐藏 `<synthetic>` 内部数据**：Detailed Usage、Token usage heatmap、模型柱状图和 cost curve 聚合统一过滤 `<synthetic>` usage entry。

### 改进

- **Claude 模型展示顺序固定**：模型明细和热力图图例按 Haiku → Sonnet → Opus 排列，其余模型按名称稳定排序。

## [0.5.13] - 2026-05-15

### 变更

- **工程 Fork 并改名为 AI Status Hub**：将扩展包名、展示名、命令 ID、配置命名空间、缓存文件名和文档中的当前工程名统一迁移到 `ai-status-hub` / `aiStatusHub`。
- **README 双语重写**：新增英文 `README.md` 与中文 `README.zh-CN.md`，说明项目从 Kimi-only 用量统计扩展为支持 Kimi / Claude / Codex / GLM / Cursor 的多 Provider 用量状态中心。
- **迁移项目级 skills**：提交 `.kimi/skills` 下的协作、编码和发版规则，并忽略本地临时 `.skills/` 目录，避免其进入 VSIX 包。
- **新增通用 AI 工具入口**：以 `.skills/` 作为共享 skills 主目录，并新增 `CLAUDE.md`、`GEMINI.md`、`.cursor/rules/ai-status-hub.mdc`、`.github/copilot-instructions.md`，让 Claude、Gemini、Cursor、Copilot 等工具能发现同一套项目规则。

## [0.5.12] - 2026-05-13

### 改进

- **localEstimate / quota 详情 Total 与总览 Size 保持一致**：
  - `estimateStateMemory` 中为 `localEstimate`（1024 bytes）和 `quota`（512 bytes）生成 `detailEntries`，包含每个字段的精确估算 + `object overhead` 项
  - Dashboard 中 `localEstimate` / `quota` 的展开详情改为统一读取 `memoryBreakdown.detailEntries` 渲染
  - 详情页 Total 行累加值 = 总览表格 Size 列显示值，消除不一致

## [0.5.11] - 2026-05-13

### 改进

- **非数组模块详情表格显示 object 并添加 Total**：
  - `Store.localEstimate` / `Store.quota` 不再跳过 object 类型，value 显示为 `[object]`，bytes 估算为 256
  - 每行根据实际类型估算 bytes：`number=8`、`boolean=4`、`string=2×length+8`、`null=0`
  - 表格底部新增 **Total** 行，累加所有项的 bytes，方便与模块总大小验证
  - `Store.storeOverhead` 同步添加 Total 行

## [0.5.10] - 2026-05-13

### 改进

- **非数组模块详情表格统一添加 bytes (est.) 列**：`Store.localEstimate` 和 `Store.quota` 的展开详情表格新增第三列 `bytes (est.)`，每个字段估算 8 bytes，与 `Store.storeOverhead` 风格保持一致

## [0.5.9] - 2026-05-13

### 改进

- **Dashboard Memory Usage 按钮间距优化**：内存标签 / 保存 / 保存全部 三个按钮间距从 8px 加大到 20px，减少误触
- **Save All 按钮去掉图标**：纯文字显示，与其他按钮风格统一
- **Store Overhead 展开详情增强**：不再只显示固定说明文本，改为显示详细的 component/value/bytes 表格，包含 activeProvider、displayMode、language、isPaused、authStatus、dataSource、listeners、reducer/dispatch 等 9 项 breakdown

## [0.5.8] - 2026-05-13

### 新增

- **Memory Usage 一键保存全部数据**：
  - 新增 `💾 Save All` / `💾 一键保存` 按钮，点击后弹出选择文件夹对话框
  - 在用户选中的文件夹下自动创建子目录（命名格式 `YYYYMMDD_HHMMSS`，如 `20260515_021115`）
  - 将所有有数据的模块（usageEntries / localEstimate / quota / estHistory）分别保存为各自 CSV 文件到该子目录
- **单独保存文件名添加时间戳后缀**：点击单个模块的 💾 保存按钮时，默认文件名后附加 `_YYYYMMDD_HHMMSS` 后缀，方便区分不同时间保存的数据

## [0.5.7] - 2026-05-13

### 改进

- **Dashboard 时间格式去掉毫秒**：`fmtTimestamp` 从 `YYYY-MM-DD HH:mm:ss.SSS` 改为 `YYYY-MM-DD HH:mm:ss`
- **详情表格滚动条**：展开表格（usageEntries / estHistory / localEstimate / quota）超出可见行数时显示垂直滚动条
- **`memoryDetailMaxRows` 扩容**：默认值 50 → 500，最大值 200 → 1000（控制传给 Webview 的最大数据条数）
- **新增 `memoryDetailDisplayMaxRows`**：默认值 40，范围 1–200，控制详情表格可见区域最大行数（滚动条阈值）
- **新增 `memoryDetailCellMaxChars`**：默认值 64，范围 8–256，控制详情表格每个单元格最大字符数
- **messageId 不再硬编码截断**：统一受 `memoryDetailCellMaxChars` 控制

## [0.5.6] - 2026-05-13

### 改进

- **Dashboard 时间格式化统一**：所有时间戳以 `YYYY-MM-DD HH:mm:ss.SSS` 显示（usageEntries / estHistory / quota 的 ResetAt 字段）
- **CSV 时间戳保持原始整数**：导出时不受格式化影响
- **EstHistoryEntry 新增窗口起始时间**：`windowStartMs`（5h 窗口开始）/ `weeklyStartMs`（7d 窗口开始），Scheduler 中通过 `resolveResetTime` 推算后填入
- **Dashboard estHistory 展开表格**：新增 `windowStartMs` / `weeklyStartMs` 两列，同步格式化显示

## [0.5.5] - 2026-05-13

### 改进

- **Estimator History 全面重构**：
  - `ApiHistoryEntry` 重命名为 `EstHistoryEntry`，扩展为 15 字段（新增 source/weeklyP/weeklyC/windowP/windowC）
  - `doShortTick` 现在也保存估算历史，可观察两次 API 调用之间的估算轨迹
  - timestamp 在存储、传输、显示、CSV 导出时均强制取整（`Math.round`）
  - 容量配置 `apiHistoryMaxEntries` 默认值提升至 10000，最大值 100000
  - Dashboard 展开表格支持 15 列（含 source 列，api*Pct 为 null 时显示 '-'）
  - CSV 导出同步更新为 15 字段

## [0.5.4] - 2026-05-13

### 新增

- **API 调用历史记录（ApiHistory）**：
  - 内存中滑动窗口保存最近 N 条 API 调用结果（FIFO），用于评估线性增量模型准确性
  - 9 个字段：timestamp（原始整数）/ apiWeeklyPct / apiWindowPct / estimatedWeeklyPct / estimatedWindowPct / localCost7d / localCost5h / weeklyK / windowK
  - 配置项 `apiHistoryMaxEntries`（默认 1000，范围 1–10000）
  - 配置项 `apiHistoryPersistOnExit` checkbox 控制是否在插件退出时写入磁盘 JSONL
  - 磁盘文件：`~/.codex/ai-status-hub-api-history-{provider}.jsonl`
  - Dashboard 内存表格新增 `Store.apiHistory` 模块，可展开详情并导出 CSV

## [0.5.3] - 2026-05-13

### 改进

- **Dashboard 内存详情全面增强**：
  - UsageEntry 展开表格展示全部 8 个字段（timestamp 显示原始 64 位整数 / inputOther / output / inputCacheRead / inputCacheCreation / cost / messageId / model）
  - 标题显示 `Recent usage entries (X/Y)`，X = 展示条数，Y = 总条数
  - 过滤 object 类型值，避免 `[object Object]` 污染
  - 新增配置项 `aiStatusHub.dashboard.memoryDetailMaxRows`（默认 50，范围 1–200）
  - 展开详情时内存按钮旁显示 💾 保存按钮，点击可将完整数据导出为 CSV

## [0.5.2] - 2026-05-13

### 改进

- **Dashboard 内存占用表格 UI/UX 全面优化**：
  - 按钮图标改为 `🔺🖥️`（展开）/ `🔻🖥️`（收起），更加直观
  - 表头（模块/内存大小/说明）和按钮文案支持 i18n 中英文切换
  - 模块名显示完整路径：`Store.usageEntries`、`Store.localEstimate`、`Store.quota`、`Store.storeOverhead`
  - 点击表格行可展开该模块具体存储数据（最多 20 条）：
    - `Store.usageEntries`：列出最近 20 条使用记录（时间/模型/费用）
    - `Store.localEstimate` / `Store.quota`：列出所有字段 key-value
    - `Store.storeOverhead`：显示固定说明文本

## [0.5.1] - 2026-05-13

### 新增

- **Dashboard 内存占用统计**：Current Usage 卡片新增 🧠 内存占用折叠表格
  - 按钮实时显示总内存（如 "🧠 内存占用 (15.32 MB)"）
  - 表格按模块内存从大到小排列：模块 | 内存大小 | 说明
  - 默认隐藏，点击按钮切换显示/隐藏
  - 每次短周期刷新自动更新数据
- 新增 `estimateStateMemory()` + `formatMemorySize()` 纯函数用于内存估算

## [0.5.0] - 2026-05-13

### 重构

- **统一 5h/7d 本地估算为线性增量模型**：
  - 删除旧的 capacity-based 校准（`tokenCapacity`、`windowCostCapacity`），替换为线性增量估算器 `ILinearEstimator`。
  - 每个窗口独立维护 `(P, C, k)`：P = 最近一次 API 百分比，C = 同一时刻本地费用，k = P / C（仅在 P > 5% 且 C > 0 时更新）。
  - Short tick 估算公式：`p = P + k * (c - C)`，实现 5h/7d 双窗口的平滑小数变化。
  - 7d 窗口本地度量从 `tokensThisCycle` 统一为 `costThisCycle`，与 5h 窗口同为 cost-based，跨厂商更通用。
- **缓存 schema 升级至 v3**：旧缓存自动失效，首次启动时使用 fallback 模式（k = 0），等待下次 API 成功后建立新的 k 值。

## [0.4.9] - 2026-05-13

### 修复

- **Tooltip 本地用量表格补全 Cache 列**：补充了之前遗漏的 `CacheR`（缓存读取）和 `CacheW`（缓存写入）两列，与 Dashboard 的详细用量表格保持一致。

## [0.4.8] - 2026-05-13

### 修复

- **Reset Time 过期后自动推算**：当 API 不可用时，cache 中的 `windowResetAt`/`weeklyResetAt` 过期后不再显示 `?` 或空字符串，而是根据周期（5h/7d）自动推算下一个重置时间点。
- **新增绝对时间显示**：Tooltip 和 Dashboard 中的重置时间格式统一改为 `下次重置时间 2026-05-17 02:25:00 (2d14h)`，同时显示绝对时间和剩余时间。
- **周期过期后用量归零**：`resolveWeeklyPct` / `resolveWindowPct` 在检测到 `resetAt` 过期后返回 0%，避免显示过期的旧用量。
- **本地用量统计范围修正**：`doShortTick` 和 Dashboard 聚合使用推算后的有效 `resetAt` 计算窗口起始时间，避免跨周期数据混入。

## [0.4.7] - 2026-05-13

### 修复

- **Tooltip 按钮点击失效**：`supportHtml = true` 时 markdown-it 将 `<div>` 内内容视为 HTML 块，不再解析 Markdown 链接语法 `[label](command:xxx)`。改用 HTML `<a href="command:xxx">` 标签，按钮点击恢复正常。
- **Tooltip 布局调整**：
  - "上次更新" 从按钮下方移到按钮上方，并追加版本号（如 `· v0.4.7`）。
  - 暂停按钮文字简化为 "Pause" / "Resume"（去除 "auto-refresh"）。
- **状态栏精简**：
  - 移除版本号 `itemVersion`，状态栏只保留 `itemWeekly` 和 `itemWindow`。
  - 暂停时 `itemWeekly` 仅显示厂商主图标（如 `$(openai)`），不显示任何文字。

## [0.4.6] - 2026-05-13

### 变更

- **Tooltip 底部操作按钮栏**：参考 `codex-ratelimit-vscode` 风格，在 tooltip 底部居中添加一行操作按钮（emoji 图标 + 蓝色命令链接）：
  - 🔄 Refresh → `aiStatusHub.refresh`
  - 📊 Show Details → `aiStatusHub.showDashboard`
  - ⚙️ Settings → `aiStatusHub.openSettings`
  - ⏸ Pause / ▶ Resume → `aiStatusHub.togglePause`
- **状态栏版本号显示**：在原来暂停按钮的位置（priority 102）添加蓝色版本号 `vX.Y.Z`（`statusBarItem.prominentForeground`），点击打开 Dashboard。

## [0.4.5] - 2026-05-13

### 变更

- **状态栏暂停按钮移至 Tooltip**：移除状态栏上的独立暂停按钮 (`itemPause`)，改为在 Tooltip 最后一行（更新时间右侧）显示 `[Pause auto-refresh]` / `[Resume auto-refresh]` 命令链接，点击即可切换暂停状态。
- **暂停时状态栏显示休眠指示器**：暂停时 `itemWeekly` 不再隐藏，而是显示 `🌘 Codex: paused`，方便用户知道扩展仍在运行只是被暂停。

## [0.4.4] - 2026-05-13

### 修复

- **Tooltip 表格改用 `<pre>` ASCII 字符表**：VS Code tooltip 中 HTML/CSS border 和 Markdown 原生表格的边框渲染均不可靠（受主题和 `supportHtml` 交互影响）。改用 `<pre>` 标签包裹 ASCII 字符表格（`+─┼─+` 边框 + 等宽字体对齐），确保边框可见、列对齐稳定。

## [0.4.3] - 2026-05-13

### 修复

- **Tooltip 表格最终稳定化**：
  - 配额汇总和本地用量表从 HTML `<table>` 改为 **Markdown 原生表格**，确保 VS Code tooltip 内正确显示边框和列对齐。
  - 本地用量表从 7 列精简为 4 列（Period / Input / Output / Cost），避免 tooltip 宽度过窄导致列挤压变形。
  - 全部 tooltip 内容合并为单次 `appendMarkdown` 调用，避免多次追加导致 markdown-it 块级解析边界错误。
  - 修复模板字符串中 `\\n` 字面量被显示为文本 `\n` 的问题。

## [0.4.2] - 2026-05-13

### 新增

- **Tooltip 全面彩色图像化**：参考 `codex-ratelimit-vscode` 的实现：
  - 进度条改为 SVG base64 data URI 彩色图像（`createSvgBar()`），颜色跟随利用率变化（白→黄→绿→粉→红），使用用户在设置中自定义的阈值颜色。
  - 配额汇总表和本地用量表改为 Markdown 表格，带边框和右对齐数字列。
  - Tooltip 启用 `supportHtml = true` 和 `isTrusted = true`，整体布局从 ASCII 代码块升级为 Markdown + HTML 混合渲染。
- **厂商私有定价配置**：`config.getPricing()` 现在优先读取厂商私有配置路径（`pricing.{provider}.models.{model}`），再回退到全局路径（`pricing.models.{model}`）。为 Kimi 新增 `pricing.kimi.models.k2_6.*` 四项定价配置项；Kimi 和 Claude 的 pricing provider 改为从配置读取，支持用户自定义。
- **官方定价链接按厂商切换**：`config.pricingOfficialUrl` 现在根据当前厂商返回对应链接（Kimi → moonshot.cn、Claude → anthropic.com、GLM → bigmodel.cn、Cursor → cursor.com、Codex → openai.com）。`package.json` 中 `pricing.officialUrl` 默认值改为空字符串，留空时自动使用厂商默认链接；用户仍可手动覆盖。

### 修复

- **切换厂商时货币自动切换**：`currency` 设置默认改为 `auto`（原 `USD`）。`auto` 模式下根据当前厂商自动推断货币：Codex/Claude/Cursor → USD（$），Kimi/GLM → CNY（¥）。Dashboard 在厂商切换时重建 HTML，货币符号同步更新。
- **修复 Kimi 默认模型名**：当本地 JSONL 中 usage entry 没有 model 字段时，原先 fallback 到全局 `defaultModelName`（`gpt-5`）。现在改为使用各厂商 pricing provider 的 `defaultModelName`（Kimi → `kimi-k2.6`）。
- **修复状态栏动画期间联网状态图标消失**：`triggerUpdateAnimation()` 现在从当前 state 计算 `staleIndicator`（💤）和 `sourceIndicator`（🌐/⛓️‍💥），并在月亮动画帧中保持显示，动画结束后再恢复常规渲染。

## [0.4.1] - 2026-05-13

### 新增

- **Claude Provider 完整实现**：
  - **鉴权**：读取 `~/.claude/.credentials.json` 的 OAuth accessToken，支持过期检查。
  - **API**：Anthropic `v1/messages` 探测请求，从 response headers 解析 rate limit（`anthropic-ratelimit-unified-5h-utilization`、`7d-utilization` 等）。
  - **本地扫描**：递归扫描 `~/.claude/projects/<hash>/*.jsonl`，解析 `type === 'assistant'` 的 usage，按 `requestId` 去重。
  - **定价**：USD（$），三模型支持（Opus $5/$25、Sonnet $3/$15、Haiku $1/$5 per M tokens），含 cache read/create 定价。
  - **UI**：图标 `$(claude)`，状态栏显示 "Claude Code Usage"。
- **Dashboard 模型用量卡片**：各聚合窗口（today / 5h / 7d / 30d / month / allTime）新增模型用量明细卡片，按 cost 降序排列，展示各模型的 tokens 和费用。
- **package.json 定价配置**：新增 `pricing.models.claudeOpus` / `claudeSonnet` / `claudeHaiku` 四项定价配置项，可在 VS Code 设置中自定义。

### 修复

- **配额百分比映射一致性**：Codex / Claude API 只返回 used_percent（无绝对限额）。统一将 `weeklyLimit` / `windowLimit` 设为 100，`weeklyUsed` / `windowUsed` 设为实际百分比值，确保 Tooltip 和 Dashboard 配额表格始终有数据可显示。
- **API 失败时本地数据回退**：当 Claude（或其他厂商）API 连接失败且本地 JSONL 不含 `rate_limits` 时，Scheduler 现在会主动扫描本地 session 文件并 dispatch `LOCAL_ESTIMATE`，确保状态栏至少显示本地用量数据（tokens、cost、entries），而不是一直显示加载动画。

## [0.4.0] - 2026-05-13

### 新增（重大功能）

- **多厂商切换架构（参考 tokscale 抽象方法）**：扩展从单一 Codex 监控改造为支持多厂商切换的通用编码助手用量监控。
  - **Provider Registry**：新增 `src/providers/registry.ts`，支持 Codex、Kimi、Claude、GLM、Cursor 五家厂商。Codex 和 Kimi 为完整实现，其余为占位接口（后续可逐步填充）。
  - **Dashboard 厂商切换下拉框**：顶部工具栏新增 `<select>` 下拉框，可实时切换当前监控的厂商，无需重启 VS Code。
  - **配置项 `aiStatusHub.provider`**：支持 `auto`/`codex`/`kimi`/`claude`/`glm`/`cursor`。`auto` 模式自动检测本地 session 目录（`~/.codex/sessions/`、`~/.kimi/sessions/`、`~/.claude/`）。
  - **各厂商数据完全隔离**：每个厂商有独立的缓存文件（`ai-status-hub-cache-v1-{providerId}.json`），切换时 Store 状态重置，Scheduler 重建。
  - **Kimi Provider 完整移植**：从参考工程 ai-status-hub 移植：
    - **鉴权**：OAuth device code flow + API Key + CLI credentials 文件 fallback
    - **API**：`api.kimi.com/coding/v1/usages` JSON body 解析
    - **本地扫描**：`~/.kimi/sessions/<session>/<conv>/wire.jsonl`，解析 `message.type === 'StatusUpdate'` 的 token_usage
    - **定价**：CNY（¥），k2.6 单模型（input ¥6.50/M，output ¥27.00/M）
  - **状态栏动态图标**：根据当前 provider 切换图标（Codex `$(openai)`、Kimi `🌘`、Claude `✴️`、GLM `🧠`、Cursor `💠`）。
  - **i18n 通用化**：`tooltip.title` 和 `dashboard.title` 从 "Codex Code Usage" 改为 "Code Assistant Usage"，适配多厂商场景。

### 架构改造

- `src/extension.ts`：重构 provider 激活逻辑，支持运行时切换和 Scheduler 重建。
- `src/store.ts`：新增 `activeProvider` 字段和 `SET_PROVIDER` action。
- `src/services/cacheService.ts`：缓存文件按 provider 隔离。
- `src/providers/base/types.ts`：`IAuthProvider` 新增可选 `initSecrets` 方法。

## [0.3.17] - 2026-05-13

### 新增

- **在 Settings UI 中恢复 `language` 配置项**：此前 `language` 的 setter 虽然保留在 `src/config.ts` 中，但已从 `package.json` 的 `contributes.configuration` 中移除，导致 Dashboard 语言切换按钮无法持久化到用户配置（fallback 到 store 内存）。现已将 `aiStatusHub.language` 重新加入 `package.json`，支持 `auto`/`en`/`zh-CN` 三档，与 VS Code 设置同步。

### Bug 修复

- **修复 Dashboard 设置按钮打开空设置面板**：`openSettings` 命令传入了错误的扩展 ID `@ext:ai-status-hub`（缺少 publisher 前缀）。VS Code 的 `@ext:` 过滤需要完整 ID（`publisher.name`），导致搜索不到任何配置项。已修正为 `@ext:kayuii.ai-status-hub`。

## [0.3.16] - 2026-05-13

### Bug 修复

- **彻底修复 `getRateLimits()` 返回错误值（P0）**：之前 `isRateLimitsNewer` 仅比较 `resets_at`，但同一个 window 内所有记录的 `resets_at` 完全相同。05/11 的 session 文件中，`resets_at=1778699210` 的记录有上百条，used_percent 从 1% → 2% → 21% → 26% 不断递增，但 `isRateLimitsNewer` 认为它们"相同"，只保留了**第一个遇到的**（2%）。
  - 现已改为**按 `timestamp` 选择最新记录**：`parseLine` 中遇到 rate_limits 时，比较记录的 `timestamp`，timestamp 更大才更新。
  - `resets_at` 降级为 tie-breaker：仅当两条记录 timestamp 完全相同时，才用 `resets_at` 打破平局。
  - 这与 codex-ratelimit-vscode 的选择策略一致（它也按 `timestamp` 取最新）。

## [0.3.15] - 2026-05-13

### Bug 修复

- **修复 `getRateLimits()` 因缓存跳过导致返回 null**：`getRateLimits()` 清空 `latestRateLimits` 后调用 `updateFileState`，但如果文件已在 `fileStates` 缓存中（未变化），`updateFileState` 直接返回现有对象而不重新解析，导致 `latestRateLimits` 始终为 null。现已改为强制重新读取文件并解析，确保每次都能正确提取 rate_limits。
- **修复 Dashboard 与状态栏/Tooltip 百分比不一致**：`buildKimiUsageData` 之前使用独立的优先级逻辑（`localEstimate` 优先），与状态栏的 `resolveWeeklyPct/resolveWindowPct`（API quota 优先）不一致。现已统一使用 `resolveWeeklyPct/resolveWindowPct`，确保三个界面显示相同的百分比。

## [0.3.14] - 2026-05-13

### Bug 修复

- **修复 `getRateLimits()` 读取到错误的旧 rate_limits**：用户本地 `~/.codex/sessions/` 中有多个 session 文件，其中 `2026/05/13` 的文件最后 rate_limits 是 `2%/46%`，而 `2026/05/11` 的文件在更晚时间（21:52）追加到了 `92%/63%`（接近官网真实值）。但由于 `fs.readdir` 按目录名顺序遍历，`2026/05/13` 排在后面，其旧值覆盖了前面的更新值。现已修复：
  1. `getRateLimits()` 每次调用前清空 `latestRateLimits`，避免被之前的扫描污染。
  2. 新增 `resets_at` 字段解析（本地 jsonl 使用绝对时间戳，而非 API 头中的 `resets_in_seconds`）。
  3. 新增 `isRateLimitsNewer()` 比较逻辑：只有遇到 `resets_at` 更大的 rate_limits 时才更新，确保始终保留最新值。
  4. `rateLimitsToQuota()` 优先使用 `resets_at` 计算重置时间，修复剩余时间显示错误。

## [0.3.13] - 2026-05-13

### Bug 修复

- **彻底修复百分比严重偏离官网（P0）**：
  1. **`resolveWeeklyPct` 优先级反转**：之前 `localEstimate.weeklyPct` 无条件优先于 `quota.weeklyUsedPct`，导致缓存恢复时默认值为 0、short tick 错误覆盖、本地 rate_limits fallback 污染后都会显示错误百分比。现已改为**API quota 为权威来源**，`localEstimate` 仅在四舍五入后与 API 值匹配时才用于保留小数精度。
  2. **本地 rate_limits 不再污染缓存**：API 失败 fallback 到本地 `rate_limits` 时，之前会调用 `processQuotaData` 将过时的本地值（如 2%/46%）写入 `~/.codex/ai-status-hub-cache-v1.json`，导致每次启动都加载错误数据。现已增加 `persistToCache` 参数，本地 fallback 时**只显示、不持久化**。
  3. **修复 `lastFetchAt` 被错误设为 `weeklyResetAt`**：`CACHE_LOADED` 之前将 `lastFetchAt` 设为 `quota.weeklyResetAt`（重置时间），导致 tooltip 显示错误，stale 检测混乱。现已改为使用缓存的 `fetchedAt` 字段。

## [0.3.12] - 2026-05-13

### Bug 修复

- **修复百分比严重偏离官网（P0）**：官网 5h 89%/7d 62%，扩展却显示 5h 2%/7d 46%。根因有两处：
  1. `archived_sessions` 中的过期 `rate_limits`（如 2%）覆盖了最新值。现已限制扫描范围，仅读取 `~/.codex/sessions/`，排除 `archived_sessions`。
  2. 多设备/headless 使用时本地 session 日志不完整，`calibration` 估算值远低于真实 API 值。现已增加漂移阈值保护：当 calibration 估算与现有 API quota 相差 >5% 时，保留 API 值，避免状态栏显示严重偏低的百分比。

## [0.3.11] - 2026-05-13

### Bug 修复

- **移除 JSONL 增量解析**：恢复全量解析，彻底消除文件前缀变化导致增量解析出错的潜在风险。ai-status-hub 全程只读 jsonl，不会写入或删除 session 文件。
- **short tick 不再用本地 rate_limits 覆盖 API 值**：只要 API 成功过（`quota` 存在），short tick 只使用 calibration 估算；仅在 API 完全不可用时才 fallback 到本地 `rate_limits`，避免过时的本地数据覆盖权威 API 百分比。

## [0.3.10] - 2026-05-13

### Bug 修复

- **修复 short tick 错误覆盖 API 百分比**：当本地 session 文件在当前周期内没有记录（`tokensThisCycle === 0`）时，calibration 估算会算出 `0%`，错误覆盖 API 返回的准确百分比。现已增加保护：只有当校准估算值 `> 0`（或 API 本身为 `0%`）时才允许 short tick 覆盖，防止状态栏显示错误的 `0%`。
- **恢复 tooltip Quota 表格显示**：之前因 Codex API 不返回绝对限额而隐藏了 Quota Summary 表格，导致 tooltip 中一个表格都没有。现已恢复显示。

## [0.3.9] - 2026-05-13

### 改进

- **Tooltip 时间格式统一**：将 `Last update` 时间从系统本地格式（可能为 12 小时制）改为固定的 `YYYY-MM-DD HH:mm:ss` 24 小时制格式，避免不同 locale 下的显示不一致。

## [0.3.8] - 2026-05-13

### UI 改进

- **更新数据刷新动画图标**：将状态栏数据刷新动画从 `🎆🎇✨` 替换为月相循环序列 `🌑🌒🌓🌔🌕🌖🌗🌘`，更贴合扩展名称中的"Status"意境。

## [0.3.7] - 2026-05-13

### 改进

- **状态栏显示优化**：状态栏第一个百分数（Weekly）后面不再显示 `%` 符号，保持与 codex-ratelimit-vscode 一致的紧凑风格。
- **参考 codex-ratelimit-vscode 改进 short tick 算法**：当 API 校准容量不可用时，short tick 会直接从本地 `~/.codex/sessions` 的 `rate_limits` 中读取 `used_percent`，实现不依赖 API 调用的实时百分比显示。
- **参考 tokscale 优化本地解析器**：
  - 增加 content hash（MD5）作为文件指纹的第三重校验，防止 mtime 不变但内容变化时漏更新。
  - 支持增量行解析：当 JSONL 文件仅追加内容时，只解析新增行，避免重复处理历史数据。
  - 去重 key 增加 model 字段，防止不同模型的相同 token 用量被误去重。

## [0.3.4] - 2026-05-13

### Bug 修复

- **修复 Codex API 调用**：参考 `codex-stats` 实现进行多项改进：
  - 添加缺失的 `chatgpt-account-id` header（从 `~/.codex/auth.json` 读取）。
  - 不再调用 `resp.text()` 读取 SSE stream（会挂起），改为立即提取 headers 后销毁 body stream。
  - 使用完整的 Codex CLI instructions payload。
  - 错误响应也标记 `authFailed`（支持 401/403 检测）。
- **延长默认刷新间隔**：60 秒 → 300 秒（5 分钟），与 Codex CLI 使用频率匹配，避免过于频繁的 API 探测。

## [0.3.3] - 2026-05-13

### 代码清理

- **删除 Kimi 遗留死代码**：移除 `src/services/authService.ts`、`src/services/apiService.ts` 及对应测试文件。
- **清理违规磁盘访问**：从 `src/utils.ts` 删除 `readKimiCliCredentials()`（直接读取 `~/.kimi/credentials/kimi-code.json`），以及仅被死代码引用的 `readApiKey`、`readOAuth`、`writeOAuth`。
- **测试同步**：`scheduler.test.ts` 改用 `IAuthProvider`/`IQuotaApiProvider` mock 对象替代已删除的具体类。

## [0.3.2] - 2026-05-13

### Bug 修复

- **修复百分比一直为 0**：`doShortTick()` 在校准容量（`tokenCapacity`/`windowCostCapacity`）无效时，会错误地将 API 百分比覆盖为 0。现已改为：仅当校准有效时才更新 `weeklyPct`/`windowPct`，保留 API 返回的真实使用率。

## [0.3.1] - 2026-05-13

### Bug 修复

- **去除硬编码人民币符号**：Dashboard 的 i18n 字符串、Chart.js 坐标轴 callback、成本标签等处原来硬编码了 `¥` 和 `RMB`，已全部改为使用配置化货币符号（默认 `$`），与 Codex/USD 定价体系保持一致。

## [0.3.0] - 2026-05-13

### 重大变更

- **完整迁移**：从 `ai-status-hub` 迁移至 `ai-status-hub`，全面支持 OpenAI Codex CLI 的用量监控与状态追踪。
- **Provider 抽象层**：引入统一的 Provider 架构（`IProvider`），将认证、API 配额、本地用量解析、定价策略与 UI 表现完全解耦，为未来多 Provider 扩展奠定基础。

### 功能

- **Codex 认证**：自动读取 `~/.codex/auth.json`，解析 JWT `id_token` 获取账户信息，使用 `access_token` 作为 Bearer Token。
- **API 配额监控**：通过向 Codex API 发送探测请求，从响应头中提取 `x-codex-primary-*`（5 小时窗口）与 `x-codex-secondary-*`（7 天窗口）的速率限制使用率与重置时间。
- **本地 JSONL 用量解析**：扫描 `~/.codex/sessions/**/*.jsonl` 与 `archived_sessions`，基于 `last_token_usage` 增量（delta）逻辑精确计算每轮对话的 token 消耗，支持模型追踪与缓存 token 钳位。
- **成本估算**：内置 USD 定价（默认 `gpt-5` 模型），支持通过 `aiStatusHub.currency` 配置币种符号（默认 `$`）。
- **状态栏 UI**：使用 `$(openai)` Codex 图标，更新动画替换为 `['🎆','🎇','✨️']`，所有文案统一为 Codex 品牌。

### 技术细节

- **Delta 解析逻辑**：直接适配 tokscale Rust 实现，处理 `last_token_usage` 为增量、总用量 stale regression 防护、缓存 token 上限钳制。
- **文件 I/O 隔离**：仅 `LocalUsageService` 与 `CacheService` 执行磁盘访问。
- **国际化**：所有用户可见字符串通过 `makeT()` 管理，新增 Codex 专用词条。
- **测试**：99 项测试全部通过，覆盖认证、API、缓存、计算、历史、调度与状态栏。
