# 开发与实验规则

以下命令和路径均以仓库根目录为起点。

自托管的在线双人实验平台：被试首次通过姓名和手机号登录时自动创建账号，报名具体 Room，在约定时间进入房间，阅读角色指导语，完成配置数量的双人对局，填写 JATOS 后测问卷，并查看被试费与支付状态。主试通过管理端管理参与者记录、版本、Room、监控、数据和付款。

## 后勤耗损常数

管理端在游戏规则方案中设置 `logisticsConstant`，取值为 2 至 2147483647 的整数，默认值为 6。连续行军和动态耗损共用公式 `1 / max(logisticsConstant - d, 2)`，其中 d 为格子到己方领地中心的曼哈顿距离。连续行军按行军前的领地计算分配成本，关闭战后耗损时仍使用该成本。启用 `dynamic6` 后，交战结束时重新计算中心，逐格扣除按耗损率计算并取整的兵力，再发放增援。

地图组绑定已发布的规则版本。后续实验使用其他常数时，创建新规则版本并绑定到新地图组。历史快照缺少该字段时使用 6。

## 技术组成

- 后端：Python 3.12、FastAPI、SQLAlchemy 2、Alembic、MariaDB 10.11、Uvicorn 单 worker。
- 前端：React、TypeScript、Vite，参与者端与管理端共享工程，视觉作用域分开。
- 问卷：JATOS 3.11.x 承载后测问卷；平台提供问卷 schema、签名 token、草稿和幂等双写。
- 部署：Docker Compose、Caddy 自动 HTTPS、MariaDB 双数据库、JATOS 数据卷和备份服务；`hostd` 维护服务为管理端硬件管理提供 Docker 与备份占用展示和清理接口。
- 实时：WebSocket `/ws/room`，进程内连接与计时任务，Room 状态和截止时间持久化到数据库。

## 目录

```text
app/
  api/            参与者、管理端、JATOS、媒体和 WebSocket 路由
  services/       名单、兵力配置方案、地图组、指导语、问卷、Room、运行时、付款、导出
  game/           任意 m×n 战斗引擎和 trial 计划
  main.py         应用工厂、健康检查、安全中间件、前端静态文件
alembic/          数据库迁移（v5 迁移为破坏性迁移）
frontend/
  src/participant 参与者端
  src/admin       管理端
  src/questionnaire JATOS 问卷组件
  src/shared      类型、API 客户端、棋盘渲染器和格式化
  e2e             Node Playwright 冒烟测试
tests/
  unit/           引擎、校验、手机号、付款和格式单元测试
  integration/    真实 uvicorn、MariaDB、WebSocket、JATOS 和 Playwright 测试
  e2e/            Python Playwright 双浏览器完整流程
scripts/          JATOS 本地环境、组件上传和备份脚本
docs/             JATOS 测试环境说明
```

## 本地开发

### 依赖

- Python 3.12 + [uv](https://docs.astral.sh/uv/)
- Node.js 20+ 与 npm
- MariaDB 10.11
- JATOS 3.11.3（macOS 可使用 `scripts/jatos_dev_setup.sh`）
- 运行浏览器测试需要 Chrome；Playwright 默认使用系统 Chrome，可通过 `CHROME_PATH` 指定

### 数据库

本地开发使用独立 MariaDB 实例，端口 `3307`，不依赖系统 3306：

```bash
MARIADB=$(brew --prefix mariadb@10.11)/bin
$MARIADB/mariadb-install-db --datadir="$PWD/../.review/mariadb-data" --auth-root-authentication-method=normal
$MARIADB/mariadbd --datadir="$PWD/../.review/mariadb-data" --port=3307 \
  --bind-address=127.0.0.1 --socket="$PWD/../.review/mariadb-run/mysql.sock" &
$MARIADB/mariadb --protocol=TCP -h127.0.0.1 -P3307 -uroot <<'SQL'
CREATE DATABASE moyo CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE DATABASE moyo_test CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER 'moyo'@'127.0.0.1' IDENTIFIED BY 'moyo_dev_password';
GRANT ALL PRIVILEGES ON moyo.* TO 'moyo'@'127.0.0.1';
GRANT ALL PRIVILEGES ON moyo_test.* TO 'moyo'@'127.0.0.1';
FLUSH PRIVILEGES;
SQL
```

`.review/` 位于仓库之外，是测试过程目录，任务结束后删除。JATOS 安装包缓存在 `.cache/jatos/jatos_mac_aarch64_java.zip`（约 120 MB），任务结束后保留，后续测试直接复用，不需要重新下载。

### 配置

复制 `.env.example` 作为生产模板；本地开发创建 `.env`：

```dotenv
PUBLIC_BASE_URL=http://127.0.0.1:8000
SECRET_KEY=<openssl rand -hex 32>
PHONE_HMAC_KEY=<openssl rand -hex 32>
PHONE_ENCRYPTION_KEY=<openssl rand -base64 32 | tr '+/' '-_'>
IDENTITY_ENCRYPTION_KEY=<openssl rand -base64 32 | tr '+/' '-_'>
DATABASE_URL=mysql+aiomysql://moyo:moyo_dev_password@127.0.0.1:3307/moyo?charset=utf8mb4
ADMIN_USERNAME=admin
ADMIN_INITIAL_PASSWORD=<至少 12 位密码>
JATOS_BASE_URL=http://127.0.0.1:9000
JATOS_STUDY_CODE=<JATOS study code>
JATOS_STUDY_ID=<JATOS study ID 或 UUID>
JATOS_API_TOKEN=<JATOS API token>
JATOS_SYNC_INTERVAL_SECONDS=60
COOKIE_SECURE=false
INACTIVITY_TIMEOUT_SECONDS=600
INACTIVITY_WARNING_SECONDS=60
TZ=Asia/Shanghai
```

`INACTIVITY_TIMEOUT_SECONDS` 和 `INACTIVITY_WARNING_SECONDS` 控制指导语、对局和休息阶段的无操作归档。告警值必须小于超时值；默认 600 秒和 60 秒。Node 无操作端到端测试使用独立的 `playwright.inactivity.config.ts` 缩短超时。

生产环境必须使用 HTTPS，`COOKIE_SECURE=true`，并设置 `TRUST_PROXY_HEADERS=true`。`IDENTITY_ENCRYPTION_KEY` 是受保护问卷字段的 Fernet 密钥，必须与 `PHONE_ENCRYPTION_KEY` 不同，并与数据库和媒体备份分开保存。

### 破坏性迁移与备份

v5 迁移 `5b8e2f4c9a71` 是破坏性迁移，执行 `uv run alembic upgrade head` 前必须完成备份：

- 删除全部 Room 相关数据：Room、预约、参与者关联、trial、回合、回合提交、问卷草稿、问卷响应、付款、事件、计时器和配置修订。
- 删除全部旧指导语版本。
- 删除 `condition_versions` 表，并从 `rooms` 删除旧条件外键和 Room 级费用字段。
- 不删除参与者记录、问卷版本、同意书版本和管理员账号。
- 不提供 v4 数据读取路径；降级迁移只能恢复表结构，不能恢复被删除的数据。

部署前备份 MariaDB 的 `moyo` 数据库、`data/media` 和 JATOS 数据卷。备份不得包含 `IDENTITY_ENCRYPTION_KEY`；密钥单独保存于凭据管理系统或离线介质，并保留异地副本。该密钥丢失后，已保存的真实姓名、支付宝手机号和证件号码无法解密。

v6 迁移 `a1c3e5f7b9d2` 只增加分析字段，不删除数据：地图组 `factors_json`、地图 `landmark_cells_json`、trial `engine_version` 和 `mechanics_json`、回合 `pre_combat_policy_json` 和 `movements_json`。历史数据这些字段为空，导出时按空对象或空数组处理。

迁移 `f2b3c4d5e6a7` 只给 `map_group_versions` 增加可空列 `max_selection_cells`，不修改已有行。旧地图组该列为 NULL，表示每回合选择数量不限；导出时输出 `maxSelectionCells: null`。

### 启动

```bash
uv sync
uv run alembic upgrade head
npm --prefix frontend install
npm --prefix frontend run build
uv run uvicorn app.main:app --host 127.0.0.1 --port 8000 --workers 1
```

必须使用单 worker。匹配队列不保存在进程内，但 WebSocket 连接和运行时定时任务保存在进程内。

首次启动会创建管理员账号并写入内置只读兵力配置方案 `default-pracEqual-formalEqAndIneq`，7 行配置全部为 A/B 10:10 均势。管理员通过 `/admin/login` 登录；参与者通过 `/login` 登录。

开发前端时可单独运行：

```bash
npm --prefix frontend run dev
```

Vite 将 `/api`、`/admin/api`、`/media` 和 `/ws` 代理到 `127.0.0.1:8000`。

## JATOS 问卷

本地 JATOS 环境、REST API、GeneralMultiple 批次启用、组件上传和验证步骤见 `docs/JATOS_TESTING.md`。

平台生成的问卷链接格式：

```text
{JATOS_BASE_URL}/publix/{studyCode}?rt={signed_token}&pid={analysis_code}
```

生产构建问卷组件时通过 `VITE_PLATFORM_BASE_URL` 注入平台地址（Docker Compose 使用 `PUBLIC_BASE_URL` 作为构建参数），并忽略组件 URL 中的 `base` 查询参数。本地测试构建问卷组件时设置 `VITE_ALLOW_BASE_OVERRIDE=true`，之后才能在组件 URL 追加 `base=<平台地址>`；可再用 `VITE_ALLOWED_PLATFORM_ORIGINS` 逗号分隔限制允许来源。

JATOS study 的批次必须允许 `GeneralMultiple`。API 创建的 study 默认只允许 `PersonalSingle` 和 `PersonalMultiple`，需要使用 JATOS 管理界面或 API 打开 `GeneralMultiple`。

问卷组件按页面逐页填写，顶部显示页码和整体进度。页面可以有标题、Markdown 说明和“仅正式完成实验的参与者填写”标记；提前结束的问卷跳过这些页面。问卷支持 SVO 分配题和眼区测验题，眼区测验图片通过 `GET /api/jatos/questionnaire/media/{asset_id}?token=...` 加载，该路由只允许访问当前问卷引用的资产。

管理端问卷编辑器的“插入 SVO 量表”和“插入眼区测验”使用内置预设。预设图片在 `app/scale_presets/rmet_images/`，插入时按 SHA-256 复用媒体资产，重复插入不会产生重复文件。

问卷组件支持草稿、重新进入、平台双写和按 JATOS result ID 幂等。管理端可以重新签发问卷链接，并手动补齐 JATOS 结果。

平台在配置 `JATOS_STUDY_ID` 和 API token 后自动轮询 JATOS 结果，默认 60 秒一次。自动同步只读取带有效签名 `rt` token 且存在 data.txt 的结果，包括尚未结束的 `STARTED` 结果；它使用问卷中的 Room 和参与者标识导入答案，走与正常提交相同的身份加密、付款和归档路径。完成时间取 JATOS 结果时间，付款截止日期据此计算。没有有效 `rt` 的旧结果保留给管理端手工导入。管理端设置页显示最近运行、最近成功、导入数量和最近错误。

JATOS API token 的有效期必须覆盖整个实验周期。自动同步只支持单 worker 部署。

问卷必须包含真实姓名、支付宝手机号和身份证明三个受保护题型。平台在草稿、上下文回显和导出中移除这些字段，提交时使用 `IDENTITY_ENCRYPTION_KEY` 加密保存到平台身份记录。JATOS 自身仍可能保存组件提交的原始答案，包括受保护字段；JATOS 管理权限、数据库和备份必须按同样的个人信息标准保护。

已进入指导语的参与者提前结束（`abandoned`、`technical_abort`、`admin_aborted`）后仍可填写并提交后测问卷。提交后按冻结的到场费生成只含到场费的 Payment，不产生基础费、绩效费与量表费，不标记为完成，也不改变归档原因。自动同步可以补录 JATOS 中已有的结果；管理端也可以从房间详情重发问卷或导入 JATOS 结果。

## 运行时规则

- 指导语版本可以包含理解测验。阅读完成后进入测验视图，全部答对才能进入对局；答对的题目锁定并显示解释，答错的题目显示提示并可修改后重交。每次提交写入 `comprehension_attempts`，没有测验的指导语直接视为通过。
- 管理端指导语编辑器的“填入内置题目”使用 `app/comprehension_presets/horizontal_a.json` 的 9 道题和两张策略图；第 9 题答案按角色设置为 ○ 或 ◇，图片按 SHA-256 复用。
- 等待阶段仅搭档未进入时允许主动退出；双方均已进入后不能退出。等待到期按 `not_full`、`no_show`、`no_start` 归档。
- 指导语、对局和休息阶段允许主动退出，归档 `abandoned`，双方 0 报酬。
- 指导语、对局和休息阶段启用无操作归档：页面可见、连接正常且连续 10 分钟没有用户手势时，先显示警告，到期归档 `abandoned`。页面隐藏时暂停计时；断线检查优先。等待和问卷阶段不启用。
- 断线时暂停计时并进入重连窗口。重连超时归档 `technical_abort`。到场且到场费参数大于 0 的参与者立即锁定，提交问卷后生成到场费；未到场或到场费参数为 0 时可以重新预约。
- 所有 Payment 的支付截止日期取问卷提交时间之后的第一个周日 24:00（Asia/Shanghai）。事件发生在周日时顺延到下周日。
- 存在任意 Payment、提前结束待问卷或已进入指导语的 RoomParticipant 的参与者不能预约新的 Room。

## 测试

所有测试使用真实代码、真实 MariaDB、真实 uvicorn、真实 WebSocket 客户端、真实 JATOS 和真实浏览器，不使用 mock。

```bash
# 单元测试（不需要数据库）
uv run pytest tests/unit

# v5 身份字段与材料校验单元测试
uv run pytest tests/unit/test_identity.py tests/unit/test_materials_v5.py

# 集成测试（需要 moyo_test 数据库）
uv run pytest tests/integration -m "not jatos"

# v5 参与者流程与运行时集成测试
uv run pytest tests/integration/test_participant_flow.py tests/integration/test_runtime_flows.py

# 真实 JATOS 双写与问卷组件测试（需要 JATOS 与 API token）
uv run pytest tests/integration/test_jatos.py

# Python Playwright 双浏览器完整流程（需要 Chrome）
uv run pytest tests/e2e

# Node Playwright 冒烟测试（自动启动测试服务器）
npm --prefix frontend run test:e2e

# Node Playwright 无操作归档测试（缩短无操作超时，自动启动测试服务器）
npm --prefix frontend run test:e2e:inactivity
```

JATOS 测试读取 `TEST_JATOS_API_TOKEN`，或读取 `.review/jatos/api_token.env`（由 `scripts/jatos_dev_setup.sh` 生成）。测试会创建独立的 JATOS study，并自动启用 GeneralMultiple。

测试数据库连接可用以下变量覆盖：

```text
TEST_DATABASE_URL
TEST_MYSQL_HOST / TEST_MYSQL_PORT / TEST_MYSQL_USER / TEST_MYSQL_PASSWORD / TEST_MYSQL_DATABASE
TEST_JATOS_BASE_URL / TEST_JATOS_API_TOKEN
PLAYWRIGHT_CHANNEL（Python 浏览器测试，默认 chrome）
CHROME_PATH（Node Playwright）
```

测试过程文件写入上层目录 `.review/`，任务结束后删除。JATOS 安装包缓存在上层目录 `.cache/jatos/`，不随测试数据删除。

## 未完成预约的处理

归档原因为 `not_full`、`no_show`、`no_start`、`abandoned`、`technical_abort` 或 `admin_aborted` 时，主试可以在房间概览逐人处理到场和缺席预约。本场已提交问卷或已有付款单的预约不适用。主试分别确认本场已线下支付或无需支付，以及后续预约资格。确认后关闭本场补交入口和付款入口，移除该参与者的待问卷提示。处理记录写入预约和管理审计，无需身份信息，不创建 Payment，不进入支付名单和报销清单。允许再次预约仅解除本场限制。系统按参与者账号识别其他房间的问卷和付款，保留其他场次和账号限制。禁止再次预约对参与者与管理端预约入口同时生效。

## 材料归档与房间配置

材料库支持按当前搜索结果批量归档已发布的自定义兵力方案、游戏规则、地图组、指导语和问卷。手动归档地图组时，同一事务归档 `map_group_prefix` 与地图组名称完全一致的双方已发布指导语。保留草稿和已有房间引用。发布同名新版地图组时，指导语继续供新版使用。

在已发布的自定义兵力方案、游戏规则、地图组、指导语或问卷详情中点击“归档”并确认，即可将该版本移入“已归档”。归档保留原版本和已有房间引用，操作写入审计日志。内置兵力方案保持只读，知情同意随新版本发布而归档。

新建房间时只自动选择已发布的材料。点击地图缩略图展开地图组，选定后列表自动收起。通过“查看归档版本”可以查找历史地图组。

## 数据与导出

- 统一 `schemaVersion = 7`。
- 完整 Room JSON：`GET /admin/api/rooms/{id}/export.json`。
- 分析 ZIP：`GET /admin/api/rooms/{id}/analysis.zip`，包含 manifest、room、participants、trials、turns、trials.csv、questionnaire、events、payment 和必要的地图图片。`payment.csv` 保留全部 Payment 记录。
- 管理端单个 JSON、单个分析 ZIP 与房间目录共用名称，例如 `纵向河流_20261222_1610_01`。依次使用地图因素水平、北京时间的开始日期和时间、房间名称。双图因素水平不同时按 A、B 顺序用 `+` 连接。重名时按创建顺序追加 `_02`、`_03`，所有入口都计入同一分钟的草稿。
- 管理端下载的分析 ZIP 均将房间文件放在 `rooms/<房间目录名>/`，顶层 `manifest.json` 保存房间 ID、目录和行数。直接调用单房间分析接口时，`room.json` 等仍在压缩包根目录。
- `GET /admin/api/rooms/export-all.zip` 包含所有非草稿房间。批量下载以北京时间的导出日期命名，例如 `Moyo_全部房间_86间_20261228.zip` 和 `Moyo_所选房间_12间_20261228.zip`。
- 在房间列表勾选当前页的房间，点击“导出所选分析 ZIP”即可下载包含所选房间的压缩包。切换分区或翻页会清空勾选。草稿房间可以批量开放预约，未完全支付的房间可以核对待支付明细并标记为已支付。标记操作记录支付时间和审计日志，系统不会转账。
- 地图组导出包含 `factors`、`maxSelectionCells` 和每张地图的 `landmarkCells`；回合导出包含 `preCombatPolicies`、`movements` 和 `submittedAt`；trial 导出包含 `engineVersion` 和 `mechanics`。
- 支付名单：`GET /admin/api/payments/export-payment-list.csv?from=YYYY-MM-DD&to=YYYY-MM-DD`，只包含问卷完成、待支付的记录，包含提前结束到场费，包含姓名和支付宝手机号，仅管理员可下载，并写入审计日志。
- 报销清单：`GET /admin/api/payments/export-reimbursement-list.csv?from=YYYY-MM-DD&to=YYYY-MM-DD`，只包含问卷完成、已支付的记录，包含提前结束到场费，包含姓名、手机号和证件号码，仅管理员可下载，并写入审计日志。身份证列写成 `="..."` 的 Excel 文本公式，避免表格软件把 18 位号码按数字解析。
- 两类清单要求问卷完成且存在身份记录。历史提前结束 Payment 如果没有问卷提交或身份记录，不进入清单，需要主试单独审计。
- 批量付款：`GET /admin/api/payments/bulk?from=YYYY-MM-DD&to=YYYY-MM-DD` 返回区间内全部 Payment，包含提前结束到场费和已支付记录；`POST /admin/api/payments/bulk-mark-paid` 只更新待支付记录并统计跳过数量。
- 分析导出使用假名分析编号 `P-` 加 12 位十六进制，不包含姓名、手机号、身份证号和内部参与者 UUID。受保护问卷字段不进入分析 ZIP。
- 单个房间、所选房间和全部房间的分析 ZIP 仅保留地图格子和分割图层引用的图片。草地种子、绘制版本、河流方向和颜色保存在 `room.json`。没有地图图片时，`media` 为空数组，ZIP 省略 `media/`，`mediaIncluded` 为 false。批量清单的标记表示是否有任一房间携带图片。指导语、理解测验和后测图片不随包导出，原有文字、题目标识和答案保留。
- 归档快照保存地图组、指导语、问卷结构、配置和媒体清单；导出材料优先使用该快照，运行数据、问卷答案和付款实时读取。
- v4 数据和读取路径已删除，不提供兼容导出。
- 平台不包含分析脚本。

## 安全

- 手机号使用 HMAC-SHA256 查找和 Fernet 加密存储，日志不记录手机号、token、密码和登录 cookie。
- 真实姓名、支付宝手机号和证件号码使用独立的 `IDENTITY_ENCRYPTION_KEY` 加密，不进入问卷答案 JSON、草稿、Room JSON 和分析导出；支付名单和报销清单按规则解密生成。
- 管理员密码使用 Argon2。
- 登录 cookie 为 HttpOnly、Secure（HTTPS）和 SameSite=Lax；管理端和参与者写操作校验 CSRF。
- 登录和问卷接口限流。
- 媒体文件通过鉴权路由访问；上传接受 PNG、JPEG、WebP 和 GIF，PNG、JPEG、WebP 由服务端重新编码并剥离 EXIF，GIF 保留原始文件与动画数据，不接受 SVG。地图单元格只接受 PNG 和 JPEG。
- 支付名单、报销清单和批量付款页面包含个人信息，只允许管理员访问并写入审计日志。
- JATOS 原始结果可能保留受保护答案，需要单独保护 JATOS 管理权限、数据库和备份。
- 公开 API 文档关闭。
- 全站建议由 Caddy 终止 HTTPS 并启用 HSTS。

## 部署

生产部署文件位于仓库根目录：

- `Dockerfile`
- `docker-compose.yml`
- `Caddyfile`
- `.env.example`
- `scripts/backup.sh`
- `DEPLOYMENT.md`

部署需要用户提供云服务器、域名和 DNS。`DEPLOYMENT.md` 包含服务器检查清单、密钥生成、破坏性迁移、JATOS study 与组件配置、证书验证、备份和恢复演练步骤。数据库备份、媒体备份和 `IDENTITY_ENCRYPTION_KEY` 必须同时保留；密钥丢失会导致已保存的身份字段无法解密。
