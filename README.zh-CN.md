# Lookout

[English](README.md)

基于 Playwright 的线上巡检、多语种检查和接口测试，报告、上传、告警共用一条流水线。

用一个文件把被测系统描述一遍，Lookout 就把它变成三套测试、按计划运行、每次生成一份独立的报告、上传出去，并在出问题和恢复时通知 Telegram、Slack 或 Lark。

```
描述 ──▶ 运行 ──▶ 收集 ──▶ 报告 ──▶ 上传 ──▶ 告警 ──▶ 清理
 target   Playwright  result.json  report.html  门户 / 静态站  TG · Slack · Lark
```

## 检查什么

| 套件 | 一条用例是什么 | 什么情况算失败 |
| --- | --- | --- |
| `inspection` 巡检 | 一个页面、一段脚本化操作、或一个接口 | 页面打不开或缺内容；对本站的请求报错；接口返回不符合预期 |
| `i18n` 多语种 | 一个页面在一种语言下 | 文案没翻译；出现别的文字体系；消息 key 或占位符泄漏；切换语言无效；文字被截断 |
| `api` 接口 | 一段多步流程，步骤之间可以传值 | 状态码或字段与预期不符 |

多语种检查会把每个页面与基准语言下的同一页面逐条对照。它同时监听页面收到的 JSON，从而区分"界面文案"（没翻译就是缺陷）和"服务端返回的内容"（只作提示），商品名之类的数据不会把真正的问题淹没。

## 每次运行产出什么

每次运行写出四个自包含文件（不依赖外部资源），能从磁盘、静态站或门户 iframe 直接打开：

- **`report.html`** —— 按用例展开的报告，带**截图对比**（巡检：每个页面的桌面版与手机版；i18n：基准语言与翻译后的同一页面并排，问题处描红），以及缺陷、步骤和指标。
- **`playwright-report/index.html`** —— Playwright 风格的测试报告：统计、状态筛选、可展开的用例及其步骤与报错。
- **`run.log`** —— 详细的带时间戳日志，每个用例、每个步骤一行。
- **`result.json`** —— 机器可读的运行结果，上面几个都由它渲染而来。

## 试一下

需要 Node 22+ 和 pnpm。

```bash
pnpm install
npx playwright install chromium
pnpm inspection        # 或 pnpm api、pnpm i18n
open runs/inspection/*/report.html
```

默认被测对象是公开的 [Lyra QA 演示站](https://demo-website-1ku.pages.dev)，它的登录页可以一键进入演示账号，所以不需要任何配置，也不需要密码。

### 不要任何账号，跑通整个闭环

```bash
docker compose up --build
```

`lookout` 按计划跑三套测试、上传每次结果并发送告警；`sink` 扮演报告门户、Telegram、Slack 和 Lark。打开 <http://localhost:8787> 可以看到每条消息和每份报告。

向已配置的渠道发一条任意级别的示例告警：

```bash
pnpm lookout alert-demo P0     # P0 | P1 | P2 | P3 | OK
```

### 给门户填充演示数据

`simulate` 先真实跑一次，再据此派生出一段更早的运行历史（复用同一批截图、时长各异、偶有失败），这样门户一上线就有饱满的运行列表和趋势：

```bash
pnpm lookout simulate inspection --runs 7 --days 6 --publish
```

## 接入你自己的系统

在 `targets/` 下加一个文件，并在 `targets/index.ts` 里登记：

```ts
import { defineTarget, is } from "@lookout/pw";

export default defineTarget({
  name: "shop",
  baseUrl: "https://shop.example.com",
  locales: [
    { code: "zh", label: "中文", script: "cjk", baseline: true },
    { code: "en", label: "English", script: "latin" },
  ],
  pages: [{ id: "home", title: "首页", path: "/", group: "商城", ready: "main", expectText: ["新品上架"], budgetMs: 3000 }],
  health: [{ id: "ping", title: "接口存活", request: { method: "GET", path: "/api/health" }, expect: { status: 200, json: { ok: true } } }],
  flows: [
    {
      id: "checkout",
      title: "加购到下单",
      group: "订单",
      steps: [
        { id: "add", title: "加入购物车", request: { method: "POST", path: "/api/cart", json: { sku: "TEE-1" } }, expect: { status: 201, json: { cartId: is.nonEmptyString } }, capture: { cart: "cartId" } },
        { id: "order", title: "下单", request: { method: "POST", path: "/api/orders", json: { cartId: "{{cart}}" } }, expect: { status: 201, json: { status: "created" } } },
      ],
    },
  ],
});
```

```bash
LOOKOUT_TARGET=shop pnpm inspection
```

接入新系统不需要写测试代码。登录、语言切换、脚本化操作和忽略规则见 [docs/targets.md](docs/targets.md)。

## 上传与告警

全部通过环境变量配置（见 [.env.example](.env.example)）。

- **门户**：设置 `LOOKOUT_PORTAL_URL` 和 `LOOKOUT_PORTAL_SECRET`，每次结果通过带签名的[上传接口](docs/publish-api.md)发送。
- **静态站**：设置 `LOOKOUT_STATIC_DIR`，结果会按静态站的目录结构放好并带索引，可以用任意服务器托管，或推到 Cloudflare Pages。
- **告警**：设置 `TELEGRAM_BOT_TOKEN` + `TELEGRAM_CHAT_ID`、`SLACK_WEBHOOK_URL`、`LARK_WEBHOOK_URL`、`ALERT_WEBHOOK_URL` 中的任意几个。

告警级别和发送时机见 [docs/alerts.md](docs/alerts.md)。简单说：新故障通知一次，同一故障三小时内不重复，恢复一定通知，全部通过则不打扰。

## 定时运行

| 环境 | 做法 |
| --- | --- |
| Docker | `docker compose up -d`（内置调度：`LOOKOUT_SCHEDULE=inspection=30m,api=1h,i18n=12h`） |
| Kubernetes | `kubectl apply -k deploy/k8s/base`（三个 CronJob 出自同一个模板） |
| GitHub Actions | [.github/workflows/scheduled.yml](.github/workflows/scheduled.yml) |
| cron | `lookout run inspection --soft` |

详见 [docs/deploy.md](docs/deploy.md)。

## 目录

```
packages/core   结果模型、流水线各阶段、报告、上传、告警渠道、请求签名
packages/pw     被测系统定义、测试夹具、页面探针、多语种规则、三套用例生成器、结果收集
packages/cli    lookout run | report | publish | notify | schedule | alert-demo | sink
targets/        每个被测系统一个文件
suites/         三个两行的 spec 文件
deploy/         Dockerfile 与 Kubernetes 配置
```

每样东西只有一份：一个结果模型、一条流水线、一个报告渲染器、一个所有用例共用的记录器。要加检查项、告警渠道或上传目的地，见 [docs/architecture.md](docs/architecture.md)。

## 开发

```bash
pnpm check    # 类型检查 + 单元测试
```

## 许可证

[MIT](LICENSE)
