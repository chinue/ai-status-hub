# AI Status Hub v2 本地估算设计文档

## AutoDL 本地统计

AutoDL 通过 Claude JSONL 解析器递归扫描 `~/.claude/projects` 下的 `c--`、`d--code-Git-rea2` 和 `d--code-Git-wz-wzopt-ds41`。在 `c--` 中，Flash 4.1、带版本后缀的 Flash 4.1 及 `deepseek-flash`（含 AutoDL 命名空间变体）沿用原归属。在混用渠道的后两个目录 中，仅当 `requestedModel` 和响应模型一致且为 `DeepSeek-V4.1-Flash-1017` 或 `DeepSeek-V4.1-Flash-1214` 时归入 AutoDL，请求名可带 `[1m]`。同文件内以官网别名请求的用量继续归 DeepSeek，其他目录沿用现有配置和模型归属规则。

两家共用逐条归属规则，然后按请求 ID 去重。AutoDL 和 DeepSeek 的共享快照键均使用 `local-usage-v6`，防止旧窗口持续续期的快照导致 1214 用量漏计或误归官方渠道。其他渠道仍用 `local-usage-v3`。

AutoDL 会先写入带 `claude_cache_creation_5_m_tokens` 或 `claude_cache_creation_1_h_tokens`、无结束原因且输出为零的临时输入估算。解析器在占用请求 ID 前跳过该记录，待最终用量写入后再统计。

复用 DeepSeek 的 UTC+8 自然日窗口，1D 为当天，7D 为当天及前六天。聚合按记录时间应用五折费率并排除未来记录。

官网余额和历史费用通过独立的网页查询读取与换算。本地日志用量和费用继续使用上面的口径。官网历史曲线将匹配模型的金额按 UTC+8 小时或天累加。

AutoDL 费用进度使用官网数据。分子为当天及之前 29 个 UTC+8 自然日的模型消费，分母为消费加可用余额。

AutoDL 状态栏显示官网余额及 30 天使用百分比。悬停和仪表盘提供费用明细及进度条。

悬停将自然日费用和操作链接分行以控制宽度，费率说明由仪表盘帮助提示展示。

## 0.6.61：提交前边界修正（2026-11-30）

LocalUsageService.dispose 增加生命周期版本；getLocalUsage 在 finally 核对版本，若扫描中途已停用/替换 Provider，则在剩余异步阶段结束后再次释放原解析器和 Cline 索引。这样进行中的 native/Claude/Cline 发现阶段不会在停用后永久留下重新建立的监听器，后续启用仍可正常发现。

Claude/Kimi/Codex 的 stat 仅将 ENOENT/ENOTDIR 作为实际删除；EACCES、临时共享访问失败等其他错误保留已有解析结果并在下轮重试。Cline 消息和任务元数据的 stat 同样区分“确实缺失”和“暂不可读”，临时失败不发布空历史；真实删除仍及时清理。

共享本地额度记录采集时间，若官方 API 等待超过短刷新周期，getRateLimits 会在回退前重读本地快照。重读沿用上次保留天数和窗口范围，不重放单次 force；时钟回拨也重新检查。正常紧接采集的额度读取继续复用结果。前文 CPU 对照基于 0.6.60，本版仅补齐上述边界并运行回归，没有另做完整 CPU 矩阵。

## 仪表盘 CPU 对照（2026-11-30）

在同机 24 逻辑线程、VS Code 1.148.0 x64、0.6.60 的独立配置中，通过真实 showDashboard 命令打开页面。六个供应商均启用，短刷新 5 秒；没有使用 --disable-gpu，并关闭后台/遮挡窗口/后台定时器节流，使三个窗口都持续更新。逐个核验活动 Webview 的 visibility=visible、Chart.js 已加载且每个页面有 4 个 Chart 实例。CPU 仍按整机 24 线程为 100% 计算，单独统计扩展宿主及完整测试进程树（含页面渲染/GPU等）。

关闭仪表盘的同轮基线：单窗口扩展宿主/整体为 0.1881% / 0.2573%，三窗口合计为 0.2401% / 0.5138%。单窗口在打开后等待 5 秒，再采样约 23 秒，结果如下：

| 仪表盘 | 扩展宿主平均 | 整体平均 | 整体采样峰值 |
|---|---|---|---|
| Codex | 0.1769% | 0.5695% | 1.8834% |
| Kimi | 0.1976% | 0.4676% | 1.5743% |
| Claude | 0.0977% | 0.2681% | 2.4138% |
| GLM | 0.1705% | 0.2879% | 1.6297% |
| 火山 | 0.0977% | 0.2790% | 1.2355% |
| DeepSeek | 0.1457% | 0.2915% | 0.9520% |

三窗口都打开 Codex 时，较短的 23.46 秒采样得到整体均值 3.2240%、峰值 10.3030%。为区分打开后的自动刷新开销与持续负担，重新启动独立实例，三个页面打开后等待 25 秒，再延长采样至 46.97 秒：扩展宿主平均 0.4906%，整体平均 1.3722%，整体峰值 4.2594%。延长采样仍覆盖周期刷新，不能将更短窗口的均值直接当作长时间稳态。

三窗口 Kimi / DeepSeek 的打开后较短采样整体均值为 1.8572% / 0.9138%，峰值为 8.4540% / 2.5185%，未分别延长采样。因此这些值与 Codex 延长采样的观察窗口不同，应保留该区别。仪表盘确有数据聚合和重绘开销，数值取决于可见周期中的数据和窗口更新状态。

共 12 组 CPU 数据（含关闭基线和延长采样）见 [cpu-dashboard-benchmark-2026-11-30.csv](cpu-dashboard-benchmark-2026-11-30.csv)；双精度 CPU 时间增量与 CSV 百分比已复算一致。测试实例和调试端口已随进程关闭，用户当前配置仍未安装插件。

## 真实 VS Code CPU 对照（2026-11-30）

在本机 24 逻辑线程、VS Code 1.148.0 x64 的真实扩展宿主中，对比 VSIX 0.6.57 与 0.6.60。每组使用临时独立用户配置/扩展目录，勾选 Codex、Kimi、Claude、GLM、火山、DeepSeek 六个供应商，短刷新 5 秒、API 刷新 300 秒，仪表盘关闭；分别运行 1 个和 3 个窗口。每阶段预热约 24 秒后采样约 23 秒，每个采样间隔约 1 秒。无插件基线另测。

百分比以整机 24 线程为 100%，通过进程树定位测试实例，汇总对应扩展宿主的 CPU 时间增量；另记录整个测试 VS Code 进程树的占用。计算使用双精度，未采用初次整数重载取整的失效数据。Windows 原生 UserModeTime + KernelModeTime 与 .NET TotalProcessorTime 的 10.18 秒交叉核对均为 0.15625 CPU 秒。

| 窗口数 | 0.6.57 扩展宿主平均 | 0.6.60 扩展宿主平均 | 降幅 | 旧/新稳定阶段峰值 |
|---|---|---|---|---|
| 1 | 3.6827% | 0.1543% | 95.81% | 5.2760% / 0.6678% |
| 3（合计） | 11.5980% | 0.3267% | 97.18% | 14.4456% / 1.2845% |

无插件稳定阶段扩展宿主均为 0%；整个 VS Code 进程树基线为单窗口 0.0485%、三窗口 0.1300%。含渲染等进程后的旧/新单窗口平均分别为 3.8706% / 0.2834%，三窗口为 11.9881% / 0.6925%。首次扫描仍有短时峰值，表格为稳定阶段，不能解释为启动也一直保持低占用。原始汇总含 startup/steady 两类数据，见 [cpu-benchmark-2026-11-30.csv](cpu-benchmark-2026-11-30.csv)。测试结束已关闭所有临时实例；用户日常配置中仍未安装此插件。

## 0.6.60：Codex/Cline 目录索引与共享快照免重写（2026-11-30）

Codex 活动和归档根目录分别建立 LocalFileIndex，聚合和额度回退共用活动文件列表；仍逐文件检查变化，仅活动日志参与 rate_limits，归档日志不混入额度。Codex 维持原本无深度限制的扫描语义，refresh/invalidate/dispose 分别刷新发现、完整清空和释放监听器。

Cline 的 ui_messages.json / .messages.json 也接入目录索引。createFileIndex 增加子目录过滤和重叠根去重，保留跳过 node_modules/.git/checkpoints、globalStorage 只读 saoudrizwan.claude-dev 的范围。默认编辑器根直接指向 Cline 扩展存储，避免监听整个 globalStorage；自定义根和 profiles 仍遵守相同过滤规则。消息文件与 task_metadata.json 的 stat 缓存继续工作，静默删除即清理条目，刷新和释放同时传给该索引。目录事件、60 秒核对和 30 秒缺失/不支持降级策略沿用 0.6.59。

CacheService 的共享快照升级为独立 v2 命名空间，正文与新鲜度分开：不可变精简 usage 逐条比较标量字段，额度只比较小型对象；相同内容不序列化历史、不计算正文哈希、不写完整快照，只原子更新 `.heartbeat`。内容变化（包括同长度修正、删除及仅额度变化）才序列化一次并原子替换正文。采集窗口切换后也按值比较，内容相同即可续期；已预热跟随窗口保持原正文对象，读取小型元数据即可。目录/记录对象和正文缓存均为现有引用，未增加逐请求历史字段；只有每个快照一份百字节级元数据。

本机三轮中位数（本地聚合，不含网络与共享文件读写）：Codex 6.8 ms、Kimi 16.3 ms、Claude 1.1 ms、GLM 2.1 ms、火山 1.3 ms、DeepSeek 1.4 ms；清单有效且日志未变化时均为 0 次目录枚举、0 次 JSONL 正文读取。Codex 额度回退约 3.7 ms、0 次目录枚举。约 2.25 万条 Codex 记录的快照续期约 2.6 ms（前版约 39.3 ms），预热跟随读取约 0.2 ms（前版约 8.8 ms），历史正文重读为 0。三个独立进程启动仅一个读取约 1 GB 日志；后续两轮所有进程均 0 次目录/JSONL/历史快照正文读取。独立脚本使用真实日志和 VS Code API mock，不是实际 VS Code CPU 百分比。

## 0.6.59：目录发现缓存（2026-11-30）

进一步优化 Kimi 未变化轮次的目录遍历。LocalUsageService.createFileIndex 统一提供 Kimi `wire.jsonl` 和 Claude `.jsonl` 文件索引，保留原深度上限与子代理目录扫描范围。首次或目录拓扑变化时递归发现文件，平时直接返回路径表；现有文件仍每轮 stat，追加、重写、retention 和移动窗口不依赖监听事件。即使删除事件丢失，已知文件 stat 失败也立即清理对应缓存记录。

Windows/macOS 每个日志根目录使用一个原生递归 fs.watch 调用（persistent=false / unref），仅 rename 或缺失 filename 的不明确事件使目录索引失效；普通文件内容 change 不触发全量枚举。拓扑变化立即关闭旧监听器，下次发现前重建，避免删除/移动根目录后保留失效原生句柄；监听 error 也关闭并重试。遍历期间发生的事件保留版本差异，下轮继续核对。每 60 秒强制核对一次，弥补事件丢失；缺失根目录、监听失败和非原生递归平台每 30 秒重新发现，不创建每目录模拟监听器。手动 refresh 无须等待事件或周期，立即清空目录索引的新鲜度，但保留日志解析状态。

仅进行本地采集的 runtime 会建立这些监听器；共享快照的跟随窗口不会为采集额外建立监听。取消勾选且不再激活的 Provider、扩展释放、退出或替换 Provider 时，LocalUsageService.dispose 释放监听器；之后重新启用能重建索引。目录索引只保留日志路径数组及每根一个监听对象，不缓存所有目录项或日志正文，本机约 396 个路径的新增空间为百 KiB 量级，无新增逐请求字段。

本机 34,474 条 Kimi 记录完整聚合连续五轮：21 / 19 / 18 / 17 / 15 ms，CPU 时间为 16 / 30 / 16 / 16 / 16 ms；每轮目录读取由 2791 次降至 31 次（剩余为 Cline 来源发现），JSONL 正文读取为 0，文件 stat 仍为 410 次。原始版本约 313 ms，0.6.58 为约 205–249 ms。监听器空闲 1200 ms 测得 CPU 时间 0 ms；手动发现刷新恢复一次完整遍历约 274 ms，正文读取仍为 0。以上为真实本机日志配合 VS Code API mock 的独立脚本结果；实际 VS Code CPU 百分比仍需安装确认。

本节替代下文 0.6.58“目录发现仍按采集周期执行，不引入递归文件监听器”的策略。

## 0.6.58：后台采集 CPU 优化（2026-11-30）

Claude、Kimi、Codex 的文件缓存以 `mtimeMs + ctimeMs + size + ino` 判断变化。未变化时不读取正文、不计算全文件哈希。完整行结尾且文件增长时，校验旧文件开头和追加边界各最多 128 字节，再从旧 size 开始读取到本轮 stat 得到的文件末尾；保留此前的 usage 对象。Claude 同时保留请求去重集合，Codex 保留模型、累计 Token、最近一次增量和该文件的额度状态。没有换行的尾部、截断、替换、边界校验失败均回到整文件流式解析；mtime/大小被保留的重写通过 ctime 检测，显式 force 可清空解析缓存。

Cline 的 `.messages.json` 和 `ui_messages.json` 按元数据缓存解析结果，任务元数据文件的变化也使缓存失效；删除、坏文件及重试行为保持原有语义。目录发现仍按采集周期执行，不引入递归文件监听器。

LocalUsageService 使用 WeakMap 复用未改变记录的已计价对象；同轮按模型批量取得费率。DeepSeek 价格键区分 UTC+8 日期及峰谷，火山区分峰谷，不合并不同费率的记录。`pricing`、币种、额外空闲日期配置的签名改变时重新计价。顺序没有变化时复用排序后的历史数组；今日、滚动窗口及 retention 在每轮重新聚合，跨日或旧记录过期不会被冻结在缓存中。

扩展为每个 LocalUsageService 注入该 Provider 的 CacheService。相同 Provider、路由、保留天数和 Cline 根目录的窗口共享精简 usage/额度快照；价格和窗口聚合仍按各窗口的配置计算。只有取得跨进程排他锁的窗口调用本地解析器，其他窗口复用快照；刷新周期内不重复扫描。快照的内容 revision 不变时复用内存对象。共享存储不可写时回退到原本的独立采集，错误不会使扩展宿主崩溃。所有新增磁盘读写只在 LocalUsageService / CacheService 内。

手动刷新绕过共享 TTL，但保留增量状态；登录/退出等显式 invalidate 则要求下一轮完整重新解析。新字段只保存文件检查点、精简 usage 的弱引用、数组引用和去重 ID，不保存日志正文；CacheService 每实例只保留一个共享快照，配置切换不会无限积累内存快照。

新增常驻缓存按每条记录约 64 字节的弱映射、引用数组及去重集合开销估算，检查点另按每文件常数空间计。本机 Codex 22,358 条、95 个有效日、单日最多 1,912 条，对应新增年日均约 5 MiB、年单日最大约 43 MiB；Kimi 34,474 条、91 个有效日、单日最多 2,929 条，对应约 8 MiB / 65 MiB，低于新增缓存的 200/400 MB 红线。精简 usage/计价对象本来已由解析器和 Store 持有，复用引用不额外保存第二份正文；快照序列化字符串只在读写期间短暂存在。以上是结构估算，不是 V8 堆峰值实测。

本机独立脚本复测：Codex 约 1.03 GB / 191 个文件，未变化扫描耗时从 1183 ms 降至 11 ms，JSONL 正文读取为 0；额度读取从 2853 ms 降至 10 ms，正文读取为 0。三个独立 Node 进程同时启动时仅一个读取日志，其他两个复用快照；后续出现日志追加时只有采集进程读取新增字节。Kimi 34,474 条记录在未变化轮次中的价格查询和费用重算调用均为 0；目录枚举仍有约 0.2 秒开销，由一个采集窗口承担。脚本使用 VS Code API mock，不代表已在真实 VS Code 中复测任务管理器的 CPU 百分比。

## 0.6.22 提交前计价审查（2026-11-09）

pricingModelKey 的 GLM-5.3 版本只识别紧跟版本号且具有词边界的 Flash / FlashX 后缀。命名空间 flash-gateway/glm-5.3、未登记后缀 superflash/flashxy 均采用旗舰参考价，避免在整个模型字符串中搜索 flash 而误套低价。标准模型、命名空间和显示名映射继续兼容。

## 0.6.19 GLM 模型费率修正（2026-11-09）

calc.pricingModelKey 新增 GLM-5.3/5.2、Flash、FlashX 的别名映射，支持厂商命名空间及显示名称，并用数字边界区分 5.30。LocalUsageService 仍逐条按实际模型重算费用，不直接采纳 Cline metadata.totalCost（可能使用其他币种/单价），不混入套餐积分。

按官方标准 API 价重扫副本：GLM-5.3 48 请求，未缓存输入费用 1.161632 元、输出 0.256424 元、缓存读取 8.141184 元，合计 9.55924 元；Claude 内 GLM-5.3-Flash 一请求 0.02547432 元；今日合计 9.58471432 元。总 Token 4,256,270 中缓存读 4,070,656，约 95.6%。旧固定占位费率算出 2.230329 元，明显低估。该重算为 API 等价金额，不是订阅成本分摊或实扣账单。

## 0.6.18 拷回的新版 Cline 会话（2026-11-09）

根因：之前只扫描 `~/.cline/data/tasks` 等目录中的 `ui_messages.json`，遗漏新版 CLI 的 `~/.cline/data/sessions/<sessionId>/<sessionId>.messages.json`。新增 data/sessions 与 sessions 默认扫描根；磁盘访问仍在 LocalUsageService，只读取消息文件，不采用副本中指向另一台机器的 messages_path，不读取 secrets/providers 等认证配置，也不读取 SQLite 数据库。

`calc.parseClineSessionUsage()` 解析 messages 数组内 assistant 的逐请求 metrics，兼容 `modelInfo.id` 与 modelId、直接 inputTokens/outputTokens/cacheReadTokens/cacheWriteTokens 及 SDK tokens.prompt/completion/cached。inputTokens 是包含缓存的输入总量：扣除缓存分类后得到未缓存输入，缓存分类限制在输入范围内；总量由互斥的输入、输出、缓存读、缓存写四类相加。不会再将缓存输入重复加到 inclusive prompt 上。

仅使用消息 ts（毫秒或 ISO 字符串）进行今日、配额窗口和 retention 聚合，忽略文件拷贝时间。按 sessionId+message.id 去重，缺少 id 时退到消息时间；复制到另一目录的同一会话只计一次。不累加伴随会话元数据中的 usage/aggregateUsage 等累计摘要，不猜测缺少明确模型的历史记录。坏文件、未完成消息、用户消息、零用量及非法时间跳过；后续扫描可读到更新、删除或拷贝完成后的文件。

本机副本实测：两份 Cline 会话共 48 请求；含缓存输入 4,215,796、输出 9,158，总计 4,224,954 Token。其中缓存读为 4,070,592，未缓存输入为 145,204。合并 Claude 一次请求后，今日共 49 请求、4,256,270 Token。网站报告 4.32M 为今日账号数据，仍有约 6.4 万差额，现有副本不能确认来源；不将官方积分或网站总数伪造成本地请求补齐。用户原始消息及凭据不写入测试或仓库。

## 0.6.17 GLM 远端配额解析（2026-11-09）

新增纯函数 calc.parseGlmQuota，解析国内站个人 Coding Plan 配额；支持 CREDIT_LIMIT/TOKENS_LIMIT、5h/周窗口、秒/毫秒重置时间、数值字符串、百分比上限及缺失字段验证。排除 MCP 月额度，不将缺少或错误响应视为清零。formatProviderStatus 对 has7dLimit=false 仅显示实际 5h 配额，保持本地 Token/费用独立于配额。具体接口及响应依据见 v2-provider-abstraction.md 的 GLM provider。

## 0.6.16 离线展示与 Cline 合并（2026-11-09）

`calc.hasQuotaData()` 区分真实配额/已校准估算与单纯本地成本。没有配额或校准依据时，不显示虚假的 0%。`formatProviderStatus()` 改为显示本地今日输入 Token 与费用，接受有效语言及货币符号；完整输入、输出、缓存、请求数与周期费用仍由 tooltip / Dashboard 展示。

`LocalUsageService` 为 Kimi/GLM 额外扫描 Cline：`~/.cline/data/tasks`、`~/.cline/tasks`，以及 Code、Code Insiders、VSCodium、Cursor 的 User/globalStorage 和 User/profiles 中 `saoudrizwan.claude-dev` 目录；兼容 VS Code Server。Windows 使用 APPDATA，macOS 使用 Library/Application Support，Linux 使用 XDG_CONFIG_HOME 或 ~/.config。限定扩展目录，跳过 checkpoints、node_modules、.git，不跟随符号链接，递归最多七层。

读取 `ui_messages.json` 的 `api_req_started`，按 `modelInfo.modelId`（兼容 payload.model/modelId）归属模型；旧记录按 `task_metadata.json` 中 `model_usage` 的 ts 查找请求时刻的 model_id，支持任务切换模型。没有明确模型依据、partial、零用量、坏 JSON 或非法时间的记录忽略，不依当前配置猜测历史模型。保留 tokensIn/tokensOut/cacheReads/cacheWrites，按现有 Provider 定价估算费用；GLM 仍使用现有固定估算费率，不代表账单。Cline 请求用 taskId+ts 去重，再与原生/Claude 日志合并应用 retention。原有 Claude projects 扫描与 Kimi 原生合并继续生效。

新增磁盘访问均位于 LocalUsageService，异常隔离当前文件/请求；原生扫描失败仍可展示 Cline 用量。每次刷新重读任务文件，删除或写入变化可在后续刷新反映。无法可靠归属的记录会漏计，不按任务总数重复累加。

格式依据：[Cline 消息字段](https://github.com/cline/cline/blob/main/apps/vscode/src/shared/ExtensionMessage.ts)、[模型元信息](https://github.com/cline/cline/blob/main/apps/vscode/src/shared/messages/metrics.ts)、[模型时间线](https://github.com/cline/cline/blob/main/apps/vscode/src/core/context/context-tracking/ContextTrackerTypes.ts)、[任务文件名](https://github.com/cline/cline/blob/main/apps/vscode/src/core/storage/disk.ts)。

> 版本：v2.0.0-draft  
> 日期：2026-05-10  
> 状态：待评审  

---

## 1. 为什么需要本地估算

Kimi API 的配额接口有调用频率限制（5h 窗口约 1000 次，7d 窗口约 100 次）。如果每次用户操作都调 API，很快会触发限流。本地估算通过读取 Kimi CLI 生成的 `wire.jsonl` 日志文件，在本地计算 token 使用量，实现：

1. **高频刷新**（每 5 秒）而不调 API
2. **更精确的百分比**（API 返回的 `weeklyUsedPct` 是整数，本地估算可到小数）
3. **成本计算**（API 不返回成本，本地根据 token × 定价计算）

---

## 2. 数据来源

### 2.1 日志文件位置

k3.0（Kimi Code）起 session 迁移至 `~/.kimi-code`，解析器同时扫描新旧两个位置：

```
~/.kimi-code/sessions/                 ← k3.0 新位置
└── wd_<project>_<hash>/
    └── <session-id>/
        └── agents/
            └── main/
                └── wire.jsonl        ← 目标文件

~/.kimi/sessions/                      ← k2.6 旧位置（只读兼容）
├── <session-id-1>/
│   ├── <conversation-id-1>/
│   │   └── wire.jsonl          ← 目标文件
│   └── <conversation-id-2>/
│       └── wire.jsonl
└── <session-id-2>/
    └── ...
```

枚举方式为递归查找两个根目录下所有 `wire.jsonl`（深度上限 6 层）。两个目录数据不重叠（迁移后新目录不含旧格式记录），不会重复计数。

### 2.2 日志文件格式

每行一个 JSON 对象。k3.0 与 k2.6 的用量记录格式不同，解析器两种都支持。

**k3.0（Kimi Code）`usage.record` 格式**：

```json
{
  "type": "usage.record",
  "model": "kimi-code/k3",
  "usage": {
    "inputOther": 977,
    "output": 334,
    "inputCacheRead": 25600,
    "inputCacheCreation": 0
  },
  "usageScope": "turn",
  "time": 1784255459897
}
```

**关键字段**：
- `time`：Unix 时间戳（毫秒）
- `model`：模型别名（如 `kimi-code/k3`），经 `normalizeKimiModel()` 归一化为 `kimi-k3`
- `usage.inputOther` / `output` / `inputCacheRead` / `inputCacheCreation`：四类 token 数
- `usageScope`：仅统计 `'turn'`（逐轮增量）；其他 scope（如未来的累计值）跳过
- 无 messageId：每个 session 独立 wire 文件，不会跨文件重复

**k2.6 旧格式**：只关心 `type === 'StatusUpdate'` 的消息：

```json
{
  "timestamp": 1715355600.123,
  "message": {
    "type": "StatusUpdate",
    "payload": {
      "message_id": "msg_abc123",
      "token_usage": {
        "input_other": 1234,
        "output": 567,
        "input_cache_read": 89,
        "input_cache_creation": 12
      }
    }
  }
}
```

**关键字段**：
- `timestamp`：Unix 时间戳（秒）
- `message.payload.message_id`：去重 key
- `message.payload.token_usage.input_other`：普通输入 token
- `message.payload.token_usage.output`：输出 token
- `message.payload.token_usage.input_cache_read`：缓存读取 token
- `message.payload.token_usage.input_cache_creation`：缓存写入 token
- 旧格式无 model 字段，计费/展示回退为 `kimi-k2.6`

### 2.3 读取策略

```typescript
interface FileState {
  mtimeMs: number;
  size: number;
  entries: UsageEntry[];
}

class LocalUsageService {
  private fileStates = new Map<string, FileState>();

  async getLocalUsage(opts: {
    cycleStartMs?: number;
    weeklyResetAtMs?: number;
    windowResetAtMs?: number;
  }): Promise<LocalAggregatedUsage> {
    return this.scanAllFiles(opts);
  }

  private async updateFileState(filePath: string): Promise<FileState> {
    const existing = this.fileStates.get(filePath);
    let stat: { mtimeMs: number; size: number };
    try {
      const s = await fs.stat(filePath);
      stat = { mtimeMs: s.mtimeMs, size: s.size };
    } catch {
      return existing ?? { mtimeMs: 0, size: 0, entries: [] };
    }
    if (existing && existing.mtimeMs === stat.mtimeMs && existing.size === stat.size) {
      return existing;
    }
    // 读取新增内容并解析
    const entries = await this.readNewEntries(filePath, existing);
    const next: FileState = { mtimeMs: stat.mtimeMs, size: stat.size, entries };
    this.fileStates.set(filePath, next);
    return next;
  }
}
```

**性能优化**：
- `fileStates` Map 增量更新：按文件路径缓存解析结果，通过 `mtimeMs + size` 检测文件变化
- 文件未变化时直接复用缓存的 `entries`，避免重复解析
- 所有文件并行读取：`Promise.all(filePaths.map(fp => readFile(fp)))`
- 单文件增量读取：记录上次读取的 offset，只读新增内容
- 去重：按 `message_id` 去重，避免同一消息被重复计数

---

## 3. 聚合逻辑

### 3.1 时间窗口定义

| 窗口 | 起始时间 | 说明 |
|---|---|---|
| 今日 | `todayStart = new Date().setHours(0,0,0,0)` | 本地时区 0 点 |
| 5h | `windowResetAtMs - 5 * 3600 * 1000` | 以 API 返回的 resetAt 为终点 |
| 7d | `weeklyResetAtMs - 7 * 24 * 3600 * 1000` | 以 API 返回的 resetAt 为终点 |
| 当前周期 | `cycleStartMs` | 由 `getCycleStartMs()` 计算 |

### 3.2 聚合结果结构

```typescript
interface LocalAggregatedUsage {
  // 今日（本地时区 0 点至今）
  tokensToday: number;          // input + output + cacheRead + cacheCreate
  costToday: number;            // ¥
  requestsToday: number;        // 消息数

  // 5h 窗口（以 windowResetAt 为终点）
  tokensIn5h: number;           // input_other
  tokensOut5h: number;          // output
  tokensCacheRead5h: number;    // input_cache_read
  tokensCacheCreate5h: number;  // input_cache_creation
  cost5h: number;               // ¥
  requests5h: number;

  // 7d 周期（以 weeklyResetAt 为终点）
  tokensIn7d: number;
  tokensOut7d: number;
  tokensCacheRead7d: number;
  tokensCacheCreate7d: number;
  cost7d: number;
  requests7d: number;

  // 当前计费周期
  tokensThisCycle: number;      // input + output + cacheRead + cacheCreate
  costThisCycle: number;        // ¥
  requestsThisCycle: number;

  // 原始 entries（用于热力图、仪表盘明细）
  entries: UsageEntry[];
}

interface UsageEntry {
  timestamp: number;  // ms
  inputOther: number;
  output: number;
  inputCacheRead: number;
  inputCacheCreation: number;
  cost: number;       // ¥
  messageId: string | null;
  model?: string;     // 预留多模型
}
```

### 3.3 成本计算

```typescript
function calculateCost(tokens: {
  inputOther: number;
  output: number;
  inputCacheRead: number;
  inputCacheCreation: number;
}, pricing: TokenPricing): number {
  const cost = (
    (tokens.inputOther / 1_000_000) * pricing.inputPerMillion +
    (tokens.output / 1_000_000) * pricing.outputPerMillion +
    (tokens.inputCacheRead / 1_000_000) * pricing.cacheReadPerMillion +
    (tokens.inputCacheCreation / 1_000_000) * pricing.cacheCreatePerMillion
  );
  return isFinite(cost) && cost >= 0 ? cost : 0;
}
```

**默认定价**（RMB，按模型族区分，见 `src/providers/kimi/pricing.ts`）：

2026-12-14，Codex 按模型末段识别 GPT-6.2 Astra/Sol、6.1 Terra、5.6 Terra/Luna 和带日期的简称。单次扫描的价格缓存按模型和促销时段分开，避免跨期混价。GLM-5.4 和 Fable/Mythos 5.2 使用独立配置。

2026-12-14，`pricingModelKey()` 优先将 `gpt-6.3-astra`、简称 `gpt-6.3` 和带日期的 Astra 快照映射到 `gpt6_3Astra`，避免套用旧版 GPT-6 Astra 的费率。详见 [Codex 定价](v2-provider-abstraction.md#codex-pricing)。

2026-10-25 新增 K3.1 Pro（含 Highspeed）与 K2.7 Code（含 Highspeed），完整四项费率、模型映射和估算边界见 [Provider 定价设计](v2-provider-abstraction.md#kimi-pricing)。`pricingModelKey()` 统一维护三家模型的版本映射，Kimi Provider 复用映射，防止 K3.1 套用 K3 价格。

kimi-k3（Kimi 开放平台 2026-07-16 公示）：
- Input（cache miss）：¥20.00 / 1M tokens
- Output：¥100.00 / 1M tokens
- Cache read（cache hit）：¥2.00 / 1M tokens
- Cache creation：¥20.00 / 1M tokens

kimi-k2.6：
- Input（cache miss）：¥6.50 / 1M tokens
- Output：¥27.00 / 1M tokens
- Cache read（cache hit）：¥1.10 / 1M tokens
- Cache creation：¥6.50 / 1M tokens

---

## 4. 线性增量估算器（Linear Incremental Estimator）

### 4.1 为什么需要新模型

旧模型使用**容量校准**（capacity-based）：在 API 成功时计算 `capacity = localTokens / (apiPct / 100)`，之后用 `currentTokens / capacity * 100` 估算。这存在三个问题：

1. **度量不统一**：7d 用 token 数，5h 用金额，跨厂商切换时需要重新校准。
2. **5h 小数不跳动**：`cost5h` 只在完整请求完成后变化，5 秒 short tick 间通常不变。
3. **低百分比误差大**：当 `apiPct < 5%` 时校准值极不稳定。

新模型改用**线性增量外推**：维护 `(P, C, k)` 三个变量，基于费用增量估算百分比变化。

### 4.2 状态变量

每个窗口（5h 和 7d）独立维护一组状态：

```typescript
interface ILinearEstimator {
  P: number;   // 最近一次 API 成功时的官方百分比
  C: number;   // 同一时刻的本地费用
  k: number;   // 比例系数，k = P / C

  update(apiPct: number, localCost: number): void;
  estimate(currentCost: number): number | null;
}
```

### 4.3 更新规则（API 成功时）

```typescript
function update(apiPct: number, localCost: number): void {
  if (apiPct > 5 && localCost > 0) {
    this.k = apiPct / localCost;
  }
  this.P = apiPct;       // P 总是更新
  this.C = localCost;    // C 总是更新
}
```

**关键设计**：
- `P` 和 `C` **总是更新**，无论百分比高低。
- `k` **仅在 `P > 5%` 且 `C > 0` 时更新**；否则保持上一次有效值。
- 当 `P < 5%` 时，使用旧的可靠 `k` 配合最新的 `P` 作为基准，避免低百分比时的巨大误差。

### 4.4 估算规则（Short Tick）

```typescript
function estimate(currentCost: number): number | null {
  if (this.k <= 0 || !isFinite(this.k)) {
    return null;
  }
  const p = this.P + this.k * (currentCost - this.C);
  return Math.max(0, Math.min(100, p));
}
```

**公式说明**：
- `p = P + k * (c - C)` = 基准百分比 + 比例系数 × 费用增量
- 边界处理：`p < 0` 截断为 `0`，`p > 100` 截断为 `100`
- Fallback：`k = 0` 时返回 `null`，保留已知额度或查询可用的本地窗口

---

## 5. 估算逻辑（Estimation）

### 5.1 统一公式

| 维度 | 7d 周期 | 5h 窗口 |
|------|---------|---------|
| **官方百分比 P** | `weeklyP` | `windowP` |
| **基准费用 C** | `weeklyC` | `windowC` |
| **比例系数 k** | `weeklyK` | `windowK` |
| **本地度量 c** | `costThisCycle` | `cost5h` |
| **估算公式** | `p7d = weeklyP + weeklyK * (costThisCycle - weeklyC)` | `p5h = windowP + windowK * (cost5h - windowC)` |

<a id="quota-percentage-resolution"></a>

### 5.2 估算 vs API 的优先级

```
API 可用且有效
  → 使用 API 返回的百分比（精确）
  → 同时更新线性估算器 (P, C, k)
  → **百分数平稳化**：若本地估算值四舍五入后的整数与 API 返回的整数一致，保留更精细的估算值；不一致时强制更新为 API 值

API 不可用（限流/网络错误）
  → 使用本地估算
  → 如果 k > 0：用线性增量公式估算
  → 如果 k = 0：使用有效额度快照，若无则保持未知

从未调过 API（首次使用）
  → 使用有效额度快照，若无则保持未知
  → 显示提示：数据基于本地日志估算
```

Claude Fable 5 使用独立的 `resolveFableWeeklyPct()`：从未观察到该额度时返回 `undefined` 并隐藏进度条；额度存在且重置时间到达后立即返回 `0`，保持进度条可见。`resolveResetTime()` 对 `resetAt <= now` 必须推进到严格晚于 `now` 的下一个周期，包括刚好落在重置时刻的边界。

### 5.3 状态流转

```
API_SUCCESS
  → state.weeklyUsedPct = apiWeeklyUsedPct（经平稳化后可能保留本地小数估算）
  → state.windowUsedPct = apiWindowUsedPct（经平稳化后可能保留本地小数估算）
  → state.dataSource = 'api'
  → 触发线性模型更新：weeklyP/weeklyC/weeklyK, windowP/windowC/windowK

API_ERROR (非 401/403)
  → state.weeklyUsedPct = weeklyEstimator.estimate(costThisCycle)
  → state.windowUsedPct = windowEstimator.estimate(cost5h)
  → state.dataSource = 'stale'
  → state.error = errorMessage

NO_CREDENTIALS
  → state.weeklyUsedPct = 0
  → state.windowUsedPct = 0
  → state.dataSource = 'no-credentials'

FIRST_LAUNCH (无缓存)
  → state.weeklyUsedPct = costThisCycle (fallback)
  → state.windowUsedPct = cost5h (fallback)
  → state.dataSource = 'local-only'
```

---

## 6. 定时器调度

### 6.1 Short Tick（5 秒）

短周期刷新从本地增量读取用量。周和 5 小时分别恢复 P、C、k，输入对应的官方口径成本。没有有效系数时保留已知额度。若无官方快照则读取本地窗口，未校准的纯本地快照允许在后续刷新时更新。无任何额度时只发布费用和明细。短周期不发起 API 请求。

### 6.2 Long Tick（60 秒）

```typescript
async function onLongTick(store: Store, authService: AuthService): Promise<void> {
  const token = await authService.resolveToken();
  if (!token) {
    store.dispatch({ type: 'AUTH_STATUS', payload: 'missing' });
    return;
  }

  try {
    const apiData = await apiService.fetchQuota(token);

    // 读取本地数据用于校准
    const localUsage = await localUsageService.getLocalUsage({
      weeklyResetAtMs: apiData.weeklyResetAt,
      windowResetAtMs: apiData.windowResetAt,
    });

    // 百分数平稳化
    const currentEstimate = store.getState().localEstimate;
    let weeklyPct = apiData.weeklyUsedPct;
    let windowPct = apiData.windowUsedPct;
    if (currentEstimate) {
      if (Math.round(currentEstimate.weeklyPct) === apiData.weeklyUsedPct) {
        weeklyPct = currentEstimate.weeklyPct;
      }
      if (Math.round(currentEstimate.windowPct) === apiData.windowUsedPct) {
        windowPct = currentEstimate.windowPct;
      }
    }

    // 更新线性估算器
    const weeklyEstimator = createLinearEstimator();
    const windowEstimator = createLinearEstimator();
    weeklyEstimator.update(weeklyPct, localUsage.costThisCycle);
    windowEstimator.update(windowPct, localUsage.cost5h);

    // 写入缓存
    await cacheService.write({
      quota: apiData,
      fetchedAt: Date.now(),
      calibration: {
        weeklyP: weeklyEstimator.P,
        weeklyC: weeklyEstimator.C,
        weeklyK: weeklyEstimator.k,
        windowP: windowEstimator.P,
        windowC: windowEstimator.C,
        windowK: windowEstimator.k,
        calibratedAt: Date.now(),
        reset5hAt: apiData.windowResetAt,
        reset7dAt: apiData.weeklyResetAt,
      },
    });

    // 更新状态
    store.dispatch({ type: 'API_SUCCESS', payload: apiData });
    store.dispatch({
      type: 'LOCAL_ESTIMATE',
      payload: {
        weeklyPct,
        windowPct,
        weeklyP: weeklyEstimator.P,
        weeklyC: weeklyEstimator.C,
        weeklyK: weeklyEstimator.k,
        windowP: windowEstimator.P,
        windowC: windowEstimator.C,
        windowK: windowEstimator.k,
        calibratedAt: Date.now(),
      },
    });

  } catch (err) {
    if (err.status === 401) {
      store.dispatch({ type: 'API_ERROR', payload: { error: 'Unauthorized', authFailed: true } });
      authService.invalidate();
    } else if (err.status === 403) {
      store.dispatch({ type: 'API_ERROR', payload: { error: 'Forbidden', authFailed: true } });
    } else {
      store.dispatch({ type: 'API_ERROR', payload: { error: err.message } });
    }
  }
}
```

---

## 7. 缓存持久化

### 7.1 缓存文件结构

```json
{
  "version": 3,
  "schema": "ai-status-hub-cache-v1",
  "writtenAt": "2026-05-13T18:00:00.000Z",
  "data": {
    "quota": {
      "weeklyLimit": 100000000,
      "weeklyUsed": 62000000,
      "weeklyUsedPct": 62,
      "weeklyResetAt": 1715960400000,
      "windowLimit": 5000000,
      "windowUsed": 1500000,
      "windowRemaining": 3500000,
      "windowUsedPct": 30,
      "windowResetAt": 1715374800000,
      "parallelLimit": 10
    },
    "calibration": {
      "weeklyP": 62,
      "weeklyC": 10,
      "weeklyK": 6.2,
      "windowP": 30,
      "windowC": 3,
      "windowK": 10,
      "calibratedAt": 1715355600000,
      "reset5hAt": 1715374800,
      "reset7dAt": 1715960400
    }
  }
}
```

### 7.2 向后兼容

旧缓存（version < 3）中的 `tokenCapacity`/`windowCostCapacity` 无法直接转换为线性模型状态（缺少费用快照 C）。**策略**：升级 schema version 至 3，旧缓存自动失效。首次启动时 `k = 0`，使用 fallback 模式，等待下一次 API 成功后自然建立新的 k 值。

### 7.3 启动时恢复

```typescript
async function init(store: Store): Promise<void> {
  const cached = await cacheService.read();
  if (cached) {
    // 恢复配额数据
    store.dispatch({ type: 'CACHE_LOADED', payload: cached.quota });

    // 恢复线性估算器状态
    if (cached.calibration) {
      store.dispatch({
        type: 'LOCAL_ESTIMATE',
        payload: {
          weeklyP: cached.calibration.weeklyP ?? 0,
          weeklyC: cached.calibration.weeklyC ?? 0,
          weeklyK: cached.calibration.weeklyK ?? 0,
          windowP: cached.calibration.windowP ?? 0,
          windowC: cached.calibration.windowC ?? 0,
          windowK: cached.calibration.windowK ?? 0,
          calibratedAt: cached.calibration.calibratedAt,
        },
      });
    }

    // 判断缓存新鲜度
    const age = Date.now() - cached.quota.lastUpdated;
    const isFresh = age < config.cacheTtlSeconds * 1000;
    store.dispatch({
      type: 'API_SUCCESS',
      payload: { ...cached.quota, dataSource: isFresh ? 'cache' : 'stale' },
    });
  }
}
```

---

## 8. 错误处理

### 8.1 文件读取错误

| 场景 | 处理 |
|---|---|
| `~/.kimi-code/sessions` 与 `~/.kimi/sessions` 均不存在 | 返回空聚合结果，所有计数为 0 |
| 单个文件读取失败 | 跳过该文件，继续处理其他文件 |
| JSON parse 失败 | 跳过该行，继续处理下一行 |
| 文件被占用 | 跳过，下次 tick 重试 |

### 8.2 估算异常

```typescript
function safeEstimate(
  estimateFn: () => number | null,
  fallbackFn: () => number
): number {
  try {
    const result = estimateFn();
    return result !== null && isFinite(result) ? result : fallbackFn();
  } catch {
    return fallbackFn();
  }
}
```

### 8.3 校准异常

- `tokenCapacity` 或 `windowCostCapacity` 为 `NaN/Infinity/负数` → 视为 `null`
- 校准值异常大（如 > 1e15）→ 视为 `null`
- 校准后百分比 > 150% → 视为 `null`（说明容量模型已失效）

---

## 9. 与旧版本的改进

| 维度 | v0.3.x | v2 |
|---|---|---|
| **文件扫描** | 同步 `fs.readSync`，阻塞主线程 | 异步 `fs.readFile`，并行读取 |
| **缓存 TTL** | 无（每次 tooltip 都重新扫描） | 30 秒内存缓存 |
| **校准模型** | Capacity-based（`tokenCapacity`/`windowCostCapacity`） | **Linear incremental（`P/C/k`）** |
| **度量统一** | 7d 用 token 数，5h 用金额 | **统一为 cost-based** |
| **低百分比处理** | 容量校准在 `P < 5%` 时误差极大 | k 保持旧值，P 更新为最新基准，误差可控 |
| **校准过期** | 无过期检测 | 基于 `resetAt` 和时间双重检测 |
| **估算 Fallback** | fallback 逻辑散落在多处 | 统一的 `safeEstimate` 包装 |
| **错误处理** | 局部 try/catch，可能漏捕获 | 每个 Service 边界独立捕获 |
| **状态修改** | 直接修改 `this.state` | 通过 `dispatch` 统一更新 |

---

## 10. 文件结构

```
src/
├── services/
│   ├── localUsageService.ts    # 本地 JSONL 扫描 + 聚合
│   ├── cacheService.ts         # 磁盘缓存读写
│   └── apiService.ts           # API 调用
├── calc.ts                     # 成本计算 + 校准 + 估算（纯函数）
└── types.ts                    # LocalAggregatedUsage 等类型
```

---

*文档结束。本地估算的所有逻辑（扫描、聚合、校准、估算、缓存）均在此文档中描述，无需参考旧代码。*

### 多模型状态栏格式与估算隔离（0.6.0）

`calc.ts` 新增纯函数 `formatProviderStatus()`，将周与 5h 窗口合并为同一状态栏文本，复用 resolveWeeklyPct / resolveWindowPct 与来源提示，兼容百分比、绝对值和动画。`remainingQuotaColor()` 根据周剩余额度选择现有颜色阈值，边界及非有限值有测试覆盖。

每个 Provider 由扩展入口分配独立 LocalUsageService、Store 和 Scheduler，后台价格解析显式携带 Provider ID，避免切换仪表盘导致其他模型金额或校准受影响。UsageEntry 结构、retention 策略和聚合算法保持不变。

### Codex 每周单窗口适配（2026-10-25）

`calc.ts` 的 `codexRateLimitsToQuota` 按 `window_minutes` 区分 300 分钟和 10080 分钟；无时长的旧记录保留 primary=5h、secondary=7d 兼容行为。只有 primary=10080 的记录映射到周额度，并返回 `has5hLimit=false`。API headers 与本地 rate_limits 使用同一转换函数，避免错误锚点把有效成本窗口推到未来。COST 仍为本地 Token × 模型单价的估算值。

### 无五小时限额的本地分析（0.6.3）

`codexRateLimitsToQuota` 在 `has5hLimit=false` 时将本地分析终点设为当前时刻，避免 now+5h 导致起点为 now，从而排除已有记录。该终点仅供成本分析使用，不显示为套餐重置时间。

### 状态栏选择归一化（0.6.4，2026-10-26）

calc.ts 新增纯函数 normalizeStatusBarProviders(value)，供 ConfigService 读取和保存共用：保留已支持 Provider 的顺序、去重并过滤未知 ID；没有有效模型时默认 Kimi。首次启动及取消最后一个选择后均保留状态栏入口；不改变计价和用量估算。

### 提前重置的权威用量与校准（0.6.6，2026-10-26）

calc.parseCodexUsage(value, now) 解析官方只读用量 JSON，校验数字、保留 0，复用 codexRateLimitsToQuota 的按时长映射。没有合法窗口时返回 null，避免把失败响应解释为额度清零。

收到官方用量下降或窗口变化时，Scheduler 丢弃该窗口旧平滑值、重建 P/C/k；官方值为 0 且 k 不可用时，短周期保持 P=0，历史累计成本不再被误认为百分比。已知官方 Codex 快照也不能被旧会话降级覆盖。此修复不删除 Token、费用、会话或历史数据；不增加 UsageEntry 字段和历史副本。

### 配额过期提示与刷新周期（0.6.7，2026-10-28）

`formatProviderStatus` 接收 `refreshIntervalSeconds`（默认 300），将配额过期阈值设为刷新间隔 + 120 秒宽限。默认每五分钟查询 API 时，七分钟内不显示 💤，超过七分钟才显示。该标记表示 API 快照过期，与本地会话是否正在交互无关；本地用量更新不刷新 API 成功时间。`buildIndicatorSuffix` 保留显式阈值参数，来源与认证指示器保持原行为。无成功时间且无配额时仍显示过期提示，不增加历史或内存字段。

### 缓存过期判定与短周期 Token 同步（0.6.8，2026-10-28）

calc.buildIndicatorSuffix 用显式 null 判定成功时间，支持时间戳 0；CACHE_LOADED 从原 fetchedAt 恢复该时间。没有时间的 cache 数据视为过期，继续使用配置轮询间隔 + 两分钟宽限。短周期同步今日和本周期输出/缓存读取/缓存创建 Token，不新增 UsageEntry 字段或数据副本。

### Claude 日志跨模型归属（0.6.10，2026-11-05）

- `calc.claudeLogProvider(model)` 根据显式模型名称分流：路径片段中的 `kimi-*` / `kimi-code/*` / `moonshot-*` 归 Kimi，末段 `glm-*`（大小写不敏感，兼容 `z-ai/GLM-*`）归 GLM；缺失、非字符串、未知名称保留原 Claude 归属。不能从被代理隐藏为 Claude 名称的记录反推真实模型。
- `ClaudeLocalParser(providerId, projectsDir)` 默认仍为 Claude；只缓存属于目标 Provider 的条目。扫描 `~/.claude/projects` 下 JSONL，递归最多 6 层以覆盖 session/subagents；不跟随符号链接。请求 ID 优先作为去重标识，缺失时使用 message ID，避免重复内容块和跨文件副本重复计费。无标识的记录保留。
- `KimiLocalParser` 保留新版和旧版原生会话扫描，并合并一个目标为 Kimi 的 Claude parser；合并按非空标识去重。`invalidate()` / force 同时失效两个来源。目录缺失、坏行、删除文件及保留天数沿用安全跳过行为。
- GLM Provider 的 localUsage 使用目标为 GLM 的 Claude parser；LocalUsageService 继续按目标 Provider 的计价器聚合今日、窗口和周期的输入、输出、缓存读取、缓存创建、请求与费用。Kimi 使用现有按模型定价；GLM 使用现有占位费率，属于估算费用，尚无官方配额 API。
- 读取复用现有本地 parser 的 IO 边界，不在 Presenter 或编排 Service 增加直接磁盘访问；不增加 UsageEntry 字段。三个目标 parser 的缓存按模型互斥，不复制全部 Claude 条目；新增开销为目录状态和 Map 元数据，不改变每条记录的存储量及原有 365 天内存预算。聚合数组仅保存现有条目引用。
- 回归：`test/claudeLocalParser.test.ts` 覆盖归属、混合模型、子代理、重复请求、保留天数、坏行、缓存更新、删除及 Kimi 合并计价；原生 Kimi 测试注入独立 Claude 目录，避免读取用户日志。

## 火山与同名模型分流

ClaudeLocalParser 现在支持 `volcengine`。按以下顺序确定归属，每条 Claude 请求只进入一个供应商：

1. `aiStatusHub.claudeLog.sessionProviders`：会话 ID 的显式归属，优先级最高；适用于历史同名 GLM 会话。
2. 模型命名空间：`volcengine/`、`ark/`、`volcengine-coding-plan/`、`volcengine-agent-plan/` 识别为火山；其他带命名空间的模型沿用原供应商规则。
3. `aiStatusHub.claudeLog.modelProviders`：裸模型完整名的归属，忽略大小写及首尾空格。
4. 原有模型族识别：DeepSeek v4.1 Flash Economy（含 v4-1 拼写/日期后缀）归火山；裸 GLM 仍归智谱、裸 Kimi 仍归 Kimi；未知别名保留 Claude 归属。

不能根据当前 API Key、当前 Base URL 或历史模型名推断过去的请求渠道。本机已观察到 `glm-5.3-flash` 和 `glm-5-3-flash` 两种拼写，但日志未保留请求域名，不能据此保证区分。会话中途切换渠道而模型名未变化时，会话级配置也无法按请求区分，需补充可审计的渠道信息后再细分；不猜测历史流量。

扫描开始时读取归属配置快照；配置签名变化自动清除文件解析缓存，即使 JSONL 的大小和 mtime 未变化也会重算归属。保留原请求去重、递归扫描、保留期和缓存 Token 分类；Cline 的现有归属规则不应用 Claude 专用覆盖。LocalUsageService 用记录时间获取火山峰谷单价，所有 Dashboard 聚合继续消费同一份重新计价的 entries。

归属变化后即使某供应商结果变为空，Scheduler 也会清除旧 entries 和本地费用，不改变官方配额，避免残留统计导致界面看似重复。

### 0.6.24 GLM 5.3 按时间切换渠道

根据用户提供的渠道历史，新增 `aiStatusHub.claudeLog.glmVolcengineCutover`，默认 `2026-11-16T13:00:00+08:00`。裸名 GLM 5.3 系列（包括 `glm-5.3-flash`、`glm-5-3-flash`）在该时刻之前归 GLM 官方，从该时刻起归火山。使用每条 assistant 日志时间，能够在同一会话内分开切换前后的请求；不依赖当前扫描时间。该信息来自用户声明，并非根据模型拼写推断。

当前优先级：会话显式覆盖 > 明确命名空间 > 有效 GLM 5.3 切换时间规则 > 完整裸模型覆盖 > 原模型族规则。留空或无效切换时间会禁用该规则；GLM 5.30 等其他版本不匹配。缓存签名包含切换时间，设置或清空都会重算。Cline 不应用 Claude 专用切换时间规则。

### 0.6.25 火山 Kimi 与官方 Kimi 费用隔离

依据用户的实际提问及本机 Claude JSONL，resolveClaudeLogProvider 在显式会话、命名空间和模型覆盖后，将 kimi-k2-8-preview / kimi-k2.8-preview、kimi-k3.1-pro / kimi-k3-1-pro 自动归火山；k3.1-pro / k3-1-pro 和 kimi-for-coding 归官方。支持大小写、首尾空格、日期后缀及 [1m] 归属标记，未知型号后缀不误匹配。

火山 Kimi 别名仅应用于 Claude 日志。原生 Kimi 的 kimi-code/k3.1-pro 也会规范化为 kimi-k3.1-pro，因此不能在合并原生日志后再次按该名字分流。通用 claudeLogProvider 补充官方裸名和 moonshotai 命名空间，保留 Cline/原生模型族语义。各供应商先过滤自己的 entries，再使用私有价格聚合，每条 Claude 请求只进入一个供应商。Kimi 无需 14:35 分界，GLM 保留 13:00 规则；K2.8 未配置价格仍仅计 Token。

### 0.6.27 官方套餐与本地费用口径

新增 parseVolcengineCodingQuota 和 fmtReportedResetTime，分别解析官方三窗口百分比与格式化实际返回的重置时间。套餐配额并非本地费用或 Token 换算，不能把内部归一化的总量 100 标记为请求次数。月重置未知时显示破折号，不推算固定 30 天；本地火山/官方 Kimi 分流与独立计价保持既有规则。

### 0.6.30 Kimi 用量解析

新增 parseKimiQuota 解析官方新旧 API 结构：月度共享和 Code 专用池、5 小时/周窗口均独立。使用严格有限非负数判断，合法 0 不视作缺失，未知/非法字段不转成 0%；旧格式优先由 limit / used / remaining 解析并按 duration/timeUnit 找到 5 小时窗口。月数据只能来自服务端，不从本地日志费用、周额度或加油包余额推导。formatProviderStatus 支持只有月窗口的快照。

## 0.6.33：GLM 官方切回与动态窗口修复

现场日志证据：同一 Claude 会话内，火山返回 message.model=glm-5-3-flash，17:22 后切回官方返回 glm-5.3-flash；两者 requestedModel 均为 glm-5.3-flash[1m]，不能用于渠道判断。旧的 13:00 时间规则误将后续官方请求划入火山。修正 resolveClaudeLogProvider：会话覆盖 → 命名空间 → 模型覆盖 → 已核对的官方点号 Flash 回复名 → 剩余 GLM 5.3 时间规则 → 其他已核对名称。时间配置仍可禁用，显式归属仍可覆盖。

官方文档 https://docs.bigmodel.cn/cn/coding-plan/overview 说明五小时积分按每次消耗五小时后动态恢复，周积分从套餐下单时起按七天刷新。GLM LocalUsageService 的五小时费用、Token 与请求数统一按 now−5h 汇总，不用 nextResetTime−5h 划桶；周窗口继续采用官方 weeklyResetAt−7d，不把积分百分比换算为金额。其他供应商沿用原边界策略。归属修复会重新读原日志，不修改原记录，火山不再包含这批 GLM 官方请求。

## 0.6.35：DeepSeek 官方本地估算

ClaudeLogProviderId 增加 deepseek；先识别显式 Ark 命名空间及 Economy 模型为火山，再识别 DeepSeek 命名空间和裸 DeepSeek 模型为官方。显式会话/模型覆盖仍优先。deepseek-flash、deepseek-v4-flash（含 vision-exp）、deepseek-v4.1-flash（含版本后缀）共用官方 Flash 费率，deepseek-v4-pro 使用官方 Pro 费率；Economy 不套官方费率。

不同渠道可能返回相同裸模型名（尤其 v4-pro、v4-flash）；日志未记录端点时无法可靠自动识别来源，需显式会话/模型归属。当前凭据不能用来推断历史请求。官方 Claude 日志独立扫描、去重与保留，不纳入火山 Economy 请求。原始日志不改写。

calc.ts 新增 parseDeepseekBalance（严格校验响应币种、数值及布尔可用状态，真实零/负余额有效，优先显示配置币种，无该币种则显示实际可用币种），formatAccountBalance（统一双语余额/赠送/充值文本），isDeepseekPeak（UTC+8 时段及假期排除）。余额不用于本地额度校准、分母或虚构请求总数。

0.6.81：现场 Claude 日志记录了带 Token 用量的 `ccs-claude-deepseek--deepseek-flash`。归属和 DeepSeek 定价共用前缀解析，按内层模型名匹配，保留原始日志和用量条目的模型名。扫描历史日志时同样应用该规则，补入漏算的本地费用曲线。

## 0.6.37：有界 JSONL 流式读取

现场扩展宿主三次崩溃的 minidump 异常码为 Chromium OUT_OF_MEMORY（0xe0000008）；本机 Claude 日志合计约 1.6 GiB，最大文件约 396 MiB。旧实现 readFile 全文后 split，多个供应商并行扫描时会同时保留大文本和数组，存在明显内存峰值风险。不能仅凭转储将所有其他扩展因素排除。

LocalUsageService.readJsonl 集中管理流式磁盘访问：64 KiB 字节块、增量 MD5 指纹、逐行回调，不保存原始会话正文；先拼接完整记录字节再 UTF-8 解码，正确处理跨块多字节字符、CRLF 和无末尾换行。单条记录上限 8 MiB，超长记录跳过至下一换行并记录数量警告，不打印原文或密钥、不修改源日志。若超长记录自身包含 usage，该条用量不会计入，需在诊断中注意日志警告。读取或回调失败返回 null，finally 关闭流，调用方保留既有缓存以便下次重试。

ClaudeLocalParser、KimiLocalParser 只保留精简用量条目，不再整文件读取/拆分。跨文件去重、模型归属和保留期不变。Codex 原生扫描也复用此服务，详见 Provider 设计。

独立进程以 --max-old-space-size=128 启动，七个扫描器并行读取现场日志成功；采样 JS heap 峰值约 39 MiB、进程 maxRSS 约 155 MiB。Node 报告的总 heap limit 为约 320 MiB，该命令仅限制 old space，不能称为总内存上限。未重启或修改用户正在运行的 VS Code。

## 0.6.38：Kimi 网页会员比例解析

calc.ts 新增 parseKimiMembershipUsage，解析实际 protobuf JSON 的 subscription_balance.amount_used_ratio / kimi_code_used_ratio，兼容对应 camelCase。必须存在有限非负的总比率才算有效；真实零值有效、显示封顶 100%，缺失字段不当 0。比率乘 100 成为现有月度显示字段；Code 是总月池的一部分，不能与总比例相加。expiry 只采用响应 expire_time，不猜测自然月重置。

monthlyFromMembership 和 monthlyCodeIsShared 标记网页来源与 Code 占比口径；只补充缺失的 Coding 月总量。该路径不变更本地日志归属、费用和 token 汇总，不把账户余额或会员池量转换为金额。

## 0.6.39：Kimi 月度组成

formatKimiMonthlyBreakdown 仅对 monthlyCodeIsShared=true 且总量/Code 均为有限合法百分比、Code 不大于总量的快照生成分段。Kimi=总量−Code，Code 保持原值；宽度按完整月池百分比计算（不是占已用比例），空白仍代表剩余额度。返回两段宽度与中英文详情，分别说明占月额度、占已用额度。零值有效，不将独立 Code 月额度相减，不为缺失/矛盾数据推算分类。

## 0.6.40：月度图例格式化

formatKimiMonthlyBreakdown 新增 kimiLegend/codeLegend，通过双语 dashboard.kimiMonthLegend 与 formatPercent(..., 2) 生成标签和占月池百分比，供 Dashboard 直接绑定文本；保留原详细悬停说明和共享池校验。

## 0.6.43：DeepSeek 官网账单解析

calc.ts 新增 parseDeepseekWebSummary、parseDeepseekRecharge、formatDeepseekBilling。只接受 code=0/data.biz_code=0 的网页业务数据，金额仅接受有限非负 number 或非空数字字符串。按 API 余额实际币种查询同币种统计，不换汇或混加货币。

累计消费直接来自 total_costs；当前可用余额为同币种 normal_wallets 与 bonus_wallets 余额之和。累计充值为 SUCCESS、REFUNDED、CHARGEBACK 已支付订单原额合计（包含后续退款/拒付订单，不含赠金）；另列退款/拒付订单原额，不将其冒充部分退款明细。CREATED/FAILED/PENDING 不计入。按 payment_order_id 去重，同 ID 冲突或未知状态使充值汇总无效；缺失/非法数据不当零。空订单列表为真实零。

按用户明确选择，百分比=累计消费÷（累计消费＋当前可用余额），不使用充值汇总作为分母。分母为零时显示破折号；已获取的真实零消费在有余额时显示 0%。这是从官网金额计算的账号资金比例，不是五小时、七天或固定套餐配额。格式化集中在 calc.ts，网页统计不覆盖本地日志 Token、定价或费用曲线。

## 0.6.44：DeepSeek 基础费用与余额差额

calculateDeepseekInitialAmount 校正公式为官网累计消费＋可用余额－基础费用，保留十位小数后持久化，仅接受正结果。其等价百分比为（官网累计消费－基础费用）÷（官网累计消费＋可用余额－基础费用）。

buildDeepseekBalanceBilling 日常只使用 API 当前余额与保存的初始金额：消费=初始金额−当前余额，百分比=消费÷初始金额。基础费用作为说明元数据，绝不在每次刷新时重复扣减。默认初始金额 10、基础费用 0；充值导致余额大于初始金额时保留公式得到的负值，不把原始比例伪造为零，进度条视觉宽度仍限制 0–100%。formatDeepseekBilling 输出紧凑消费/余额/初始摘要，整数初始金额显示一位小数；公式与基础费用等详细说明用于气泡。本地模型 Token 定价和费用曲线不变。

## 0.6.48：Provider 标识格式化

calc.formatProviderLogo 接收 Provider ui.mainIcon，返回可直接用于 WebView 的可信标识 HTML。仅识别本项目 Emoji 和 OpenAI/Claude Codicon 名称，未知值返回中性菱形，不透传任意 HTML。Codicon 字形转换为内联 SVG，使用 currentColor 随主题变化；来源、CC BY 4.0 授权链接及坐标转换记录于随包 THIRD_PARTY_NOTICES.md。不在 Presenter 加载字体、访问磁盘或拼接外部图片。

## 0.6.49：紧凑账单项和热力图布局计算

formatDeepseekBilling 新增 items（text、label），花朵表示花费、钱袋表示余额、房屋表示总额；summary 由三项文本拼接。金额沿用币种和精度处理，初始金额公式不变；label 通过 makeT 同时支持中英文。

calculateHeatmapLayout 是无外部依赖的纯函数，可序列化到 WebView 复用：原日历宽度＝列数×12＋(列数−1)×2；双图间距 clamp(可用宽−两张原日历宽，4，28)。不足时缩放比例＝(可用宽−间距)÷两张原日历宽，最多 1；格子、格间距和日历宽度统一缩放。未知/暂时为零的容器宽度保留原尺寸，WebView 隐藏时不覆盖已应用布局。

## 0.6.50：费用曲线标题格式化

formatCostCurveTitle 为自包含纯函数，接收本地化基础标题、顺序累计采样与货币符号，自尾向前查找有效有限数字并格式化为两位小数。真实零显示 0.00；空序列、全 null/非法序列不附金额，避免把未获取数据冒充零。函数可序列化到 WebView 复用，避免 Presenter 再维护金额格式。

## 0.6.51：状态栏余额图标

formatProviderStatus 的 DeepSeek 余额段将 Balance / 余额文字前缀改为 makeT 提供的钱袋图标，图标与货币符号之间不留空格，例如 💰¥9.47。余额数值、币种、消费百分比、可用性警告及数据源标识仍由原逻辑处理，悬停账单说明保持原样。

## 0.6.52：宽屏间距修正

calculateHeatmapLayout 的 pairGap 改为 max(4, 可用宽−两张原始日历宽)，移除最大 28px 限制，使宽屏剩余空间增大图间距；最小间距和缩放计算保留。未知宽度时的 28px 只是初始化后备值。

## 0.6.55：鲸鱼标识包装

formatProviderLogo 为已知鲸鱼 Emoji 增加独立 provider-whale-mark span，供 Dashboard 做字形视觉补偿；标识仍位于 aria-hidden 装饰容器内，未知值安全后备和其他图标路径不变。

## DeepSeek 自然日窗口（0.6.56）

calc.ts 新增 deepseekCalendarWindows（UTC+8 整日边界）、formatDeepseekDay、formatDeepseekCurveTime（WebView 共用的日期和曲线时间格式）、deepseekCalendarDate（详细用量和展开视图共用的日期/月/整点键与月初 00:00）。LocalUsageService 对 DeepSeek 将 today 和兼容字段 5h 都聚合为当天 00:00 至当前时刻；7d 从今天往前六个日期的 00:00 起累计，忽略配额传入的滚动重置时间，排除未来日志。每天 00:00 切换窗口。其他 provider 的聚合逻辑保持原有规则。

官网导出与本机日志覆盖差异及逐日对比见 v2-dashboard-design.md 的“2026-11-19 至 2026-11-25 官网导出核对”。费用仍为本地估算，不能将官网日合计当作独立请求直接追加。

0.6.57：formatDeepseekCurveTime 增加可选 dayEndMs。仅在非周曲线、时间等于指定日末且为 UTC+8 零点时返回 24:00:00；日初零点、未传日末或周曲线仍使用原有格式。统计边界和费用计算不变。

## 0.6.62：费用曲线纵向网格

`calc.ts` 新增纯函数 `buildCostCurveGridLines(startMs, endMs, windowKey, deepseek)`，输出时间戳与虚线标志。以窗口起点为第 0 条线：5h 步长 30 分钟，DeepSeek 1D 步长 1 小时，均按偶数实线、奇数虚线；7D 步长 24 小时且全部实线。无效、零长度或倒序范围返回空数组，不完整间隔不越界，最多生成 1000 条以防异常范围。函数无外部依赖，可序列化到 WebView，独立于 Chart.js 刻度自动省略及累计费用数据。

`buildDeepseekPricingBands` 校验所选窗口由一个或七个完整的 UTC+8 自然日组成，复用计价函数 `isDeepseekPeak`，输出带峰谷标记的起止时间。1D 合并连续同费率小时，全天空闲日只需一个区间。7D 为每个自然日输出一个区间，只要有一个高峰小时便标记整日。仪表盘通过本地曲线消息传递区间。

0.6.63：`formatDeepseekCurveTime()` 增加可选 `compact` 参数（默认 false），仅用于横轴紧凑标签：1D 返回 UTC+8 小时数字，显式指定的日末为 `24`；7D 返回 `M.D` 日期。原有调用和悬停提示继续输出完整时间。横轴刻度复用 `buildCostCurveGridLines()` 中的实线位置，标签与网格保持对齐。

## 0.6.64：官网费用桶解析

`parseDeepseekCostCurve()` 检查网站 cost 响应的 code、biz_code、起止范围、3600/86400 秒 bucket、币种及费用有效性；按所选币种汇总全部模型和 API Key，同一桶费用相加后按时间排序，以桶末端生成累计点，当前桶截到 now，未来端点保持 null。零值保留；空桶返回空点集，缺少币种或畸形数据返回 null，不伪造零费用。官网数据独立于本地 entries，不注入本地 Token、费用聚合和去重集合；纯函数无磁盘 IO 或模型调用。

0.6.65：`formatDeepseekWebsiteTotal()` 仅在官网响应 ready 时，逆序取最后一个有限且非负的累计金额，调用 fmtCurrency 使用当前币种输出两位小数。未来 null 和非法值跳过，合法零值输出 0.00，无数据或失败返回 undefined。累计点不能相加。该函数用于 CURRENT USAGE 斜线后的官网金额，所有金额格式仍封装在 calc.ts。

0.6.67：`formatCostCurveTitle()` 增加可选 compact（默认 false）。默认格式保持标题＋括号金额；compact 为 true 时输出“标题 金额”，空标题输出纯金额，用于 DeepSeek 标题的本地/官网独立节点。继续取最后有效累计点、跳过未来 null 并保留零值，函数独立无依赖，可序列化到 WebView。

## 0.6.75：紧凑悬停格式化

formatDeepseekTooltipSections(state, locale, currencySymbol) 纯函数负责 DeepSeek 悬停表格和图形。账户金额优先使用 accountBilling 的币种与初始金额；无账单时只显示余额/赠送/充值余额。账户资金条显示已用与剩余，宽度限定在 0–100%，分母无效时省略百分比图形。

本地 1D/7D 的总 Token = inputOther + output + cacheRead + cacheCreation，缓存仅计一次；对应蓝/绿/黄色条分别表示输入、输出和缓存读写之和。格式复用 drawBorderTable、fmtTokens、fmtNumber 和 fmtCurrency。SVG 为内存中生成的 data URI，沿用现有状态栏图形方式，不读取磁盘或网络。非有限/负数显示为缺失或省略图形；全零构成为空灰条，不产生 NaN/Infinity。官网日/周曲线数据未写入 Store，此悬停不伪造官网周期金额，详细官网金额仍在仪表盘查看。

0.6.76：formatDeepseekTooltipSections 增加可选官网快照参数。仅显示匹配 UTC+8 当前日及当前币种的官网累计费用，并使用快照 fetchedAt 显示独立更新时间；缺少、失效、异常或空数据不当作零费用。快照经现有 formatDeepseekWebsiteTotal 取最后有效累计点，官网 Token/请求数没有采集因此不显示。资金进度同一表格行，图例为段落，1D/7D 条形图各为独立表格行，避免 Markdown 换行合并。

### Codex reset

`parseCodexReset` 只读取 AIHOT 页面 React Router 索引表中 Codex current 的 announced direct_reset，优先 estimate，缺失时读取 schedule。formatCodexReset 转换到本地时间并隐藏过期时段。预告不影响用量或窗口锚点。

formatCodexReset 由状态栏和仪表盘共用，CodexReset 数据结构定义在 types.ts。

### Codex weekly start

codexWeeklyStart 优先沿用本周已确认的起点。相同周截止时间内，已用比例从正数降到零，或下降至少两个百分点且剩下原已用比例的一半及以下时，推定发生了提前重置。日志与官方截止时间允许相差一分钟。以首次观察到变化的时间近似重置时刻，AIHOT 预告不参与计算。LocalUsageService 从 weeklyStartMs 开始累计七日和本周期的请求、Token 与费用，包含边界记录。今日和五小时统计独立。

## Kimi K3.2 Flash 与周额度（0.6.99）

Kimi Code 的 kimi-code/k3.2-flash 和 Claude 日志中的 k3.2-flash 均归入 Kimi。计价先匹配 k3_2Flash，再回退到 K3。月度方案缺少有效 limit_7d 时，parseKimiQuota 将 has7dLimit 设为 false，状态栏与仪表盘隐藏官方周额度，本地七日统计不受影响。

## Codex 第三方模型统计隔离（0.6.100）

Codex 在 CC Switch 等工具接入第三方模型后，k3.2-flash、kimi-for-coding 等会话也会写入 ~/.codex/sessions 的 token_count；开启统一会话历史后供应商标识也会统一为 custom，因此不能依赖 model_provider 区分官方消耗。isCodexOfficialModel(model) 按模型名判定官方 OpenAI 系列（gpt、codex、o1/o3/o4 前缀，兼容命名空间前缀与大小写），模型名缺失时按官方处理以保持旧记录口径；k3、kimi、glm、deepseek 等第三方模型名返回 false。

LocalAggregatedUsage 新增 officialCost5h 与 officialCostThisCycle：Codex 供应商仅累计 isCodexOfficialModel 为 true 的成本，其他供应商等于 cost5h、costThisCycle。cost5h、costThisCycle、tokens* 与 entries 仍保留全部模型的总成本与明细，供本地用量和模型分布展示。SharedLocalUsage 仅缓存原始 entries 与 rateLimits，entries 结构未变且 officialCost* 每次聚合现算，0.6.101 起 Codex 共享键改用 codex-v4 并包含排除名单，避免复用旧额度。

## Codex 混合日志（0.6.101）

aiStatusHub.codexLog.thirdPartyModels 按完整模型名忽略大小写匹配，默认空列表。已知第三方命名空间和名单内的 GPT 别名不参与官方成本、额度快照及重置样本。无模型名的历史记录沿用原口径。官方与第三方共用同一模型名时，排除该名称会作用于全部同名记录。Kimi 费率以人民币计价，除以 pricing.codex.cnyPerUsd 后计入 Codex 美元明细，该配置也参与价格缓存失效判断。

## Gemini 本地日志解析（0.6.102–0.7.8）

### gemini-local-parser

`GeminiLocalParser`（`src/providers/gemini/localParser.ts`）通过 `LocalUsageService.createFileIndex` 同时扫描 Antigravity 三端会话日志（`${GEMINI_CLI_HOME || GEMINI_DATA_DIR || ~/.gemini}/{antigravity,antigravity-cli,antigravity-ide}/brain/<id>/.system_generated/logs/transcript.jsonl`）与 Gemini CLI 日志（`tmp/*/chats/session-*.jsonl` 与旧版 `session-*.json`）。`descend` 回调按层级严格剪枝（`maxDepth = 3`，仅进入 `brain/<convId>/.system_generated/logs` 与 `tmp/<projectHash>/chats`，跳过 `steps/*`、`scratch/*` 与 artifacts），同时 `LocalUsageService.createFileIndex` 对 `rename` 事件按 `descend` 过滤无关子目录变更，防止活跃对话期间反复销毁重建 `FSWatcher`；对 `mtimeMs < retentionStart` 的超期冷文件跳过解析以节省堆内存。`parseAntigravityTranscriptRecord` 直接将 `input_tokens` 记为未缓存输入 `inputOther`（不扣除 `cache_read_tokens`），将 `output_tokens` / `thinking_tokens` 合并为 `output`，并以 `agy:<conversationId>#<step_index>` 跨端去重。`resolveLocalWindowStart` 在 `resetAt <= 0` 或 `resetAt - windowMs >= now` 时将本地统计起点钳制回退为滚动窗口 `now - windowMs`，避免未启动占位或 24h 日配额导致 5H/7D 统计归零。
