# 软件席位管理与客户端模拟（题 172 / 172-2）

可在浏览器直接运行的席位/设备管理页面，零运行时第三方依赖。本批次在父任务（虚拟滚动、版本化通知
修订）之上，新增 **172-2 高级 CSV 导出**：高级资源懒加载、升级/取消与基础编辑资格解耦，并用预装的
真实 Chromium（Playwright 驱动）做了端到端观测与回归复验。

## 本次新增（172-2 高级 CSV 导出）要解决的问题

旧客户端在“只改一行标题”这类基础编辑时，也会把高级导出资源一起下载下来。本次改造把**基础编辑**与
**高级导出**两条路径彻底分开：

- 高级 CSV 引擎 `exporter.mjs` 只在“对已获批设备真正点击导出”的那一刻才 `import()` 懒加载；
  冷开、保存基础编辑、获批、取消高级都不会下载它。
- D1、D2 各保留原来的 **1 个基础席位且恒定为 1**：升级（grant）与取消（cancel）都不触碰基础席位，
  因此任何时候基础“保存编辑”资格不变。
- 高级权限 `granted` 与基础席位相互独立；取消高级会立即撤权并吊销该设备全部已签发、未领取的令牌，
  前端同时撤销 `blob:` 地址，使旧领取入口在同一时刻失效。

## 12 KiB 冷开脚本预算是怎么满足的

题面要求：Chromium 冷开后保存第一条基础编辑、待传输稳定，**实际加载的脚本响应体合计 ≤ 12 KiB**。

- 中文展示文案全部放进 `index.html` 里的内联 `<script type="application/json" id="i18n">`。
  它属于 HTML 响应，不是脚本资源，不计入脚本传输预算；JS 里只保留英文状态码与逻辑。
- 四个核心模块（`state / virtual-list / entitlements / app`）由 esbuild 打包、压缩、标识符改写为
  **单个 `public/app.min.js`**；懒加载的 `exporter.mjs` 标记为 external，不进核心包。
- `scripts/build.mjs` 在构建结束时硬断言产物 ≤ 12 KiB，超预算直接退出非零。
- esbuild 只是**开发期构建工具（devDependency）**；运行时仍是零依赖的 Node 静态服务，构建产物
  `public/app.min.js` 已随仓库提交，Docker 镜像内无需 npm install、无需联网。

## 目录结构

```
.
├── Dockerfile / docker-compose.yml  # 一键容器构建（node:22-alpine，零运行时依赖）
├── server.js                        # 零依赖静态服务 + 延迟模拟（exporter.mjs 180ms、通知 40/330ms）
├── package.json                     # esbuild 仅 devDependency；start/build/test 脚本
├── scripts/build.mjs                # esbuild 打包 + 12KiB 预算断言
├── public/
│   ├── index.html                   # 页面骨架 + 内联 i18n JSON（中文文案，不计入脚本预算）
│   ├── app.min.js                   # 构建产物：冷开唯一加载的核心脚本（≤12KiB）
│   ├── data/                        # devices / current(v41) / old(v40)
│   └── src/                         # 可读源码（改后需 npm run build 重新生成 app.min.js）
│       ├── state.js                 # 台账、epoch 单调通知修订、席位统计
│       ├── virtual-list.js          # 虚拟滚动 + 行对象池
│       ├── entitlements.js          # 高级权限/标题/一次性领取令牌，基础席位恒定 1
│       ├── exporter.mjs             # 高级 CSV 引擎（懒加载资源，首次导出才下载）
│       ├── app.js                   # 页面装配、传输/耗时观测、window.__SEAT_APP__
│       └── styles.css
└── tests/
    ├── run-browser-tests.cjs        # 真实 Chromium 全自动复验（36 项断言）
    ├── report.json                  # 最近一次运行的结构化观测（已保留）
    ├── downloads/                   # 真实下载的 CSV 原件（已保留）
    └── screenshots/                 # 冷开/可领取/取消前后/回归截图（已保留）
```

## 本地启动

### 方式一：Node 直接运行（推荐，零运行时依赖）

```bash
npm install          # 仅安装开发期构建工具 esbuild（运行服务本身不需要 node_modules）
npm run build        # 由 public/src 生成 public/app.min.js，并断言 ≤12KiB
npm start            # 等价 node server.js，默认 0.0.0.0:8080
# 自定义端口：PORT=8090 HOST=127.0.0.1 node server.js
```

浏览器打开 <http://127.0.0.1:8080>，健康检查：`curl http://127.0.0.1:8080/healthz`。

> 仓库已附带构建好的 `public/app.min.js`，因此即使跳过 `npm install`/`npm run build`，
> 直接 `node server.js` 也能运行；只有修改 `public/src` 后才需要重新 `npm run build`。

### 方式二：Docker / Compose 一键启动

```bash
docker compose up --build -d
docker compose ps
docker compose down
```

> 本隔离开发容器内没有 Docker 守护进程，Dockerfile/compose 已做结构与 COPY 路径校验，
> 实际运行验证通过等价入口 `node server.js` 完成（见下方“实际验证记录”）。

## 测试账号

纯本地环回模拟，**无登录、无账号体系、无鉴权**，打开即用，不需要任何账号密码。
设备 D1/D2 与“客户端席位”均为虚构业务数据。

## 手动验证步骤（与题面操作顺序一致）

1. 冷开页面（全新上下文/禁用缓存），在“高级 CSV 导出”卡片选择 D1、标题填“测试”，点 **保存编辑（基础）**。
   展开“高级导出传输观测”，确认只加载了 `app.min.js`、`exporter.mjs` 显示“未加载”。
2. D1 点 **确认升级（获批高级）**：基础席位仍显示 1 席，传输量不增加、高级引擎仍未加载。
3. D1 点 **导出 CSV（高级）**：约两三百毫秒后出现绿色 **领取 CSV**，提示令牌与“文件对应 D1 / 测试”；
   点击领取得到 `export-D1.csv`，内容对应 D1 与标题“测试”。
4. 切到 D2，单独 **确认升级** → **导出 CSV** 生成可领取文件（截图记录取消前状态）。
5. D2 点 **取消高级**：领取入口立即消失、旧 `blob:` 被撤销；再点 **导出 CSV** 被明确拒绝。
6. D2 仍可 **保存编辑（基础）**；切回 D1 仍能 **导出 CSV** 并再次领取。
7. 全程观察“D1 1 席 · D2 1 席（升级/取消均不变）”与每台设备的状态行。

## 自动化验证（真实浏览器）

使用容器预装的 Chromium + 全局 Playwright：

```bash
NODE_PATH=/opt/node-22/lib/node_modules node tests/run-browser-tests.cjs
```

脚本自动启停服务、为每类用户开全新上下文（禁缓存、抓每条脚本响应的真实响应体字节），产出
`tests/report.json`、`tests/screenshots/`、`tests/downloads/`。

## 实际验证记录（本环境真实执行，非推断）

最近一次运行：**36 项断言全部通过**。数值为该次真实观测，不同机器/轮次会有小幅波动。

### 冷开脚本预算与懒加载隔离

| 观测点 | 实测 |
| --- | --- |
| 冷开 + 第一条基础编辑后加载的脚本 | 仅 `app.min.js` 一个 |
| 脚本**响应体**合计（网络抓包 `resp.body()` 与页面 `encodedBodySize` 两口径一致） | **11884 B（11.61 KiB）≤ 12288 B（12 KiB）** |
| 基础编辑 / 获批后是否下载 `exporter.mjs` | 否（资源时序与网络抓包均无该文件） |
| 高级引擎 `exporter.mjs` 体积 / 模拟延迟 | 775 B / 180 ms（对齐附件 `lab.json`） |

### D1：保存“测试” → 获批 → 真实下载

- 获批但**未导出**时的实际脚本传输量：**11884 B**（只有冷开核心，高级引擎未加载）。
- 首次导出 **点击 → 可领取** 耗时：页面 `performance` 口径 **约 190–254 ms**，外挂墙钟
  **约 318–382 ms**（其中含 180 ms 高级资源模拟下载）；该次只新增 1 条脚本请求即 `exporter.mjs`。
- 真实下载 `tests/downloads/export-D1.csv`（28 B，UTF-8 BOM）：

  ```
  device,title
  D1,测试
  ```

### D2：获批 → 生成可领取文件 → 取消高级（取消前后均保留观测）

| 时刻 | 领取入口 | 高级权限 | 基础席位 | 旧令牌 / 旧 blob |
| --- | --- | --- | --- | --- |
| 取消前（截图 `12-d2-before-cancel.png`） | 可见且有 `blob:` href | granted | 1 | 有效 |
| 取消后（截图 `13-d2-after-cancel.png`） | 隐藏且无 href | 已撤权 | **仍 1** | `claim()` 返回 `bad-token`，旧 `blob:` 再次 fetch 被拒绝 |

- 取消后再次 **导出 CSV**：输出“导出被拒绝（no-grant）”，领取入口仍隐藏，且不签发新令牌
  （令牌数取消前后不变）。
- D2 取消后仍成功保存基础编辑（标题更新为“D2再编辑”）；切回 D1 仍可导出并再次下载，
  文件仍为 `D1,测试`（`tests/downloads/d1-reexport-export-D1.csv`）。
- 全程 D1/D2 基础席位始终各 1 席。

### 三类用户当天行为（各自独立全新上下文）

| 用户类型 | 实测 |
| --- | --- |
| 当天只编辑 | 全程无 `exporter.mjs`，脚本传输即冷开核心 11884 B |
| 获批后立刻首次导出 | 获批未导出传输 11884 B；点击→可领取约 190 ms（页面）/ 334 ms（墙钟）；此时才加载 775 B 高级引擎 |
| 获批后离开不导出 | 获批未导出实际传输 **11884 B**，高级资源始终不加载 |

### 父任务能力回归（同一套测试复验）

- 冷开首屏 DOM 设备行 **18（≤100）**；滚完全部 2400 台累计新建仍 **26 行**、当前 DOM 18、对象池备用 8。
- 逆序通知：v41 `released` 接受、v40 `active` 拒绝，台账保持 `released v41`，重放幂等。
- 筛选/筛掉全部设备不改实际席位：恒 `总 2400 / 占用保留 2399（失联 799）/ 已释放 1`；
  客户端模拟查询 D2399 体现“已释放（确认版本 v41）”。

## 通知/资源延迟与数据说明

- `server.js` 对 `/data/old.json` 延迟 330ms、`/data/current.json` 延迟 40ms，稳定复现“新版本先到、
  旧版本后到”的逆序场景；对 `/src/exporter.mjs` 延迟 180ms，对齐附件 `dist/lab.json`，
  用于观测高级资源的真实下载耗时。
- 所有静态资源带 `Cache-Control: no-store`，保证每次冷开都走完整网络路径，传输字节为真实响应体。
- `public/data/*.json` 取自附件，设备号 D0001–D2400，初始 known 1599、inactive 799、active 2。
