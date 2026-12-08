---
title: "Ghostfolio 自托管实战：Docker Compose、NPM 与 PostgreSQL 备份"
date: 2026-12-08T21:13:00+08:00
draft: false
slug: "ghostfolio-docker-compose-deployment"
categories: ["投资", "工具"]
tags: ["Ghostfolio", "Docker", "Docker Compose", "Nginx Proxy Manager", "自托管", "PostgreSQL"]
summary: "记录一套 Ghostfolio 自托管方案：容器只通过 Docker 内网通信，NPM 负责 HTTPS，PostgreSQL 定时备份，并覆盖行情配置、升级和只读 MCP 接入。"
---

把交易记录、持仓和资产净值放在自己管理的服务里，是我选择自托管 Ghostfolio 的主要原因。它不依赖某个第三方记账平台持续运营，数据也可以随时从 PostgreSQL 完整导出。

这篇文章记录一套已经跑通的部署方案：Ubuntu 24.04、Docker Compose、Nginx Proxy Manager，Ghostfolio 镜像固定为 `3.99.0`。实例供单用户使用，基础货币设为 CNY。除了启动容器，我也会记录行情数据源、备份升级和只读 MCP 接入。

文中域名和密钥均为示例。`.env`、Ghostfolio Security Token、MCP Bearer Token 都不应出现在公开文章或 Git 仓库中；如果真实凭证曾经泄露，应立即更换。

## 一、整体架构

这套部署有三个核心容器：

| 容器 | 作用 | 网络与暴露方式 |
|---|---|---|
| `ghostfolio` | Web 应用与 API | 仅接入 Docker 网络，由 NPM 反向代理 |
| `ghostfolio-db` | PostgreSQL 16 | 仅接入内部网络 |
| `ghostfolio-redis` | Redis 7 | 仅接入内部网络 |

访问链路如下：

```text
浏览器
  ↓ HTTPS
Nginx Proxy Manager
  ↓ nginx-proxy-manager_default 网络
Ghostfolio:3333
  ↓ ghostfolio_internal 网络
PostgreSQL / Redis
```

这里有两个重要约束：

- Ghostfolio 不映射宿主机端口，外部流量只能经过 NPM。
- PostgreSQL 和 Redis 不加入 NPM 网络，也不对宿主机开放端口。

NPM 需要已经加入 `nginx-proxy-manager_default` 网络。开始之前，可以用 `docker network ls` 和 `docker network inspect nginx-proxy-manager_default` 确认网络及容器连接情况。

目录保持简单即可：

```text
~/ghostfolio/
├── .env
├── docker-compose.yml
├── backup.sh
└── backups/
```

```bash
mkdir -p ~/ghostfolio/backups
cd ~/ghostfolio
```

## 二、生成密钥

四个密钥都使用十六进制随机值。相比包含 `$`、`#`、`/` 等字符的随机字符串，十六进制值更不容易在 `DATABASE_URL`、Shell 和 Redis 命令中引起转义问题。

```bash
cd ~/ghostfolio

echo "POSTGRES_PASSWORD=$(openssl rand -hex 32)" > .env
echo "REDIS_PASSWORD=$(openssl rand -hex 32)" >> .env
echo "ACCESS_TOKEN_SALT=$(openssl rand -hex 32)" >> .env
echo "JWT_SECRET_KEY=$(openssl rand -hex 32)" >> .env

chmod 600 .env
```

生成的 `.env` 结构如下，尖括号只是占位符，不需要再次手工替换：

```ini
POSTGRES_PASSWORD=<64 位十六进制随机值>
REDIS_PASSWORD=<64 位十六进制随机值>
ACCESS_TOKEN_SALT=<64 位十六进制随机值>
JWT_SECRET_KEY=<64 位十六进制随机值>
```

不要把他人的示例密钥用于生产环境，也不要在部署后随意修改这些值。尤其是 `ACCESS_TOKEN_SALT` 和 `JWT_SECRET_KEY`，更换前应先确认对现有登录状态和访问令牌的影响。

## 三、Docker Compose 配置

完整的 `docker-compose.yml` 如下：

```yaml
name: ghostfolio

services:
  db:
    image: postgres:16-alpine
    container_name: ghostfolio-db
    restart: unless-stopped
    cap_drop:
      - ALL
    cap_add:
      - CHOWN
      - DAC_READ_SEARCH
      - FOWNER
      - SETGID
      - SETUID
    security_opt:
      - no-new-privileges:true
    environment:
      POSTGRES_USER: ghostfolio
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD}
      POSTGRES_DB: ghostfolio-db
    volumes:
      - ghostfolio_db_data:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U ghostfolio -d ghostfolio-db"]
      interval: 10s
      timeout: 5s
      retries: 5
    networks:
      - internal

  redis:
    image: redis:7-alpine
    container_name: ghostfolio-redis
    restart: unless-stopped
    cap_drop:
      - ALL
    cap_add:
      - CHOWN
      - SETUID
      - SETGID
    security_opt:
      - no-new-privileges:true
    command: >
      sh -c "chown -R 999:999 /data &&
             exec redis-server --requirepass ${REDIS_PASSWORD} --stop-writes-on-bgsave-error no"
    environment:
      REDIS_PASSWORD: ${REDIS_PASSWORD}
    volumes:
      - ghostfolio_redis_data:/data
    healthcheck:
      test: ["CMD-SHELL", 'redis-cli --pass "$${REDIS_PASSWORD}" ping | grep PONG']
      interval: 10s
      timeout: 10s
      retries: 5
    networks:
      - internal

  ghostfolio:
    image: ghostfolio/ghostfolio:3.99.0
    container_name: ghostfolio
    restart: unless-stopped
    init: true
    cap_drop:
      - ALL
    security_opt:
      - no-new-privileges:true
    environment:
      DATABASE_URL: "postgresql://ghostfolio:${POSTGRES_PASSWORD}@db:5432/ghostfolio-db?connect_timeout=300"
      REDIS_HOST: redis
      REDIS_PORT: "6379"
      REDIS_PASSWORD: ${REDIS_PASSWORD}
      ACCESS_TOKEN_SALT: ${ACCESS_TOKEN_SALT}
      JWT_SECRET_KEY: ${JWT_SECRET_KEY}
      TRUST_PROXY: "1"
    depends_on:
      db:
        condition: service_healthy
      redis:
        condition: service_healthy
    healthcheck:
      test: ["CMD-SHELL", "curl -f http://localhost:3333/api/v1/health"]
      interval: 30s
      timeout: 10s
      retries: 5
    networks:
      - internal
      - nginx-proxy-manager_default

volumes:
  ghostfolio_db_data:
  ghostfolio_redis_data:

networks:
  internal:
    name: ghostfolio_internal
  nginx-proxy-manager_default:
    external: true
```

这份配置有几个不能随意省略的细节：

- `ghostfolio/ghostfolio` 固定为 `3.99.0`，避免 `latest` 在重建容器时带来未经测试的升级。
- `DATABASE_URL` 不包含 `sslmode`。在这套内部无 TLS 的 PostgreSQL 配置中，加入 `sslmode=prefer` 反而会触发连接错误。
- Redis 健康检查使用 `$${REDIS_PASSWORD}`。双美元符号让 Compose 保留变量表达式，由容器内的 Shell 展开。
- 三个服务都使用 `cap_drop: ALL` 和 `no-new-privileges:true`，数据库与 Redis 只补回运行所需的 capability。
- 数据保存在命名卷中。不要因为排查问题而执行 `docker compose down -v`，它会删除数据卷。

版本号也是配置的一部分。换用其他 Ghostfolio 版本时，应先核对其环境变量、数据库和 Prisma 要求，不要假设这份配置可以不加修改地适用于所有版本。

## 四、配置 Nginx Proxy Manager

先为实例配置 DNS 记录，再在 NPM 中进入 **Hosts → Proxy Hosts → Add Proxy Host**：

| 字段 | 示例值 |
|---|---|
| Domain Names | `finance.example.com` |
| Scheme | `http` |
| Forward Hostname / IP | `ghostfolio` |
| Forward Port | `3333` |
| Block Common Exploits | 开启 |
| Websockets Support | 开启 |

在 **SSL** 选项卡中选择或申请证书，然后开启 **Force SSL** 和 **HTTP/2 Support**。

Forward Hostname 填容器名 `ghostfolio`，而不是宿主机 IP。NPM 会通过共享 Docker 网络内的 DNS 解析这个名称，因此不需要把 Ghostfolio 的 `3333` 端口发布到宿主机。如果保存后 NPM 报主机不可达，优先检查两个容器是否都接入了 `nginx-proxy-manager_default`。

## 五、启动与初始化

启动并检查状态：

```bash
cd ~/ghostfolio
docker compose up -d
docker compose ps
```

首次启动需要执行数据库迁移，等待一至两分钟，确认 `db`、`redis` 和 `ghostfolio` 都变为 `healthy`。如果异常，先看应用日志：

```bash
docker compose logs --tail=100 ghostfolio
```

初始化时按顺序完成三件事：

1. 通过域名访问实例，注册第一个账户。第一个账户会自动成为 `ADMIN`。
2. 保存系统一次性显示的安全令牌。它只显示一次，丢失后需要按当前版本的流程重新生成。
3. 进入 **Admin Control**，关闭 **User Signup**，避免公开实例被他人注册。

如需确认数据库中的角色，可以执行：

```bash
docker compose exec db psql -U ghostfolio -d ghostfolio-db
```

```sql
SELECT id, role FROM "User";
```

结果中的 `role` 应为 `ADMIN`。确实需要手工提升权限时，再将下面的占位符替换为实际用户 ID：

```sql
UPDATE "User" SET role = 'ADMIN' WHERE id = '<用户 ID>';
```

用户别名不在 `"User"` 表中，需要关联 `"Access"`：

```sql
SELECT u.id, u.role, a.alias
FROM "User" u
LEFT JOIN "Access" a ON u.id = a."userId";
```

基础货币在界面中设置：先在 **Admin Control → Market Data** 添加 `CNY`，再进入 **Settings → Base Currency** 选择 `CNY`。新版 Ghostfolio 不再依赖 `BASE_CURRENCY` 环境变量。

## 六、行情数据源与 A 股代码

Ghostfolio 默认使用 Yahoo Finance，美股、主流 ETF 和加密货币通常可以直接使用。A 股场内基金需要带交易所后缀：

| 市场 | Yahoo Finance 格式 | 示例 |
|---|---|---|
| 上海 | 数字代码加 `.SS` | `510300.SS` |
| 深圳 | 数字代码加 `.SZ` | `159915.SZ` |

苹果“股市”App 同样使用 Yahoo Finance 数据，可以先用它测试代码能否找到，但这只能作为辅助判断，不能替代 Ghostfolio 内的实际查询。

无法自动获取行情的标的可以切换为 `MANUAL` 数据源，定期补充价格。私募和部分银行理财也可以从一开始就使用 `MANUAL`。如果净值日期晚于报告观察日，应在备注中明确写出数据截止日期，避免把滞后净值误认为实时估值。

免费数据源覆盖不足时，再评估 EODHD 等付费服务。先确认具体标的能否查询，比只看“支持某个交易所”的宣传更可靠。

## 七、PostgreSQL 备份

`~/ghostfolio/backup.sh` 内容如下：

```bash
#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"
mkdir -p backups

STAMP=$(date +%Y%m%d-%H%M%S)
docker exec ghostfolio-db pg_dump -U ghostfolio -d ghostfolio-db \
  | gzip > "backups/ghostfolio-${STAMP}.sql.gz"

find backups -name 'ghostfolio-*.sql.gz' -mtime +14 -delete
```

赋予执行权限：

```bash
chmod +x ~/ghostfolio/backup.sh
~/ghostfolio/backup.sh
```

用 crontab 每天凌晨三点执行，路径中的用户名需要替换：

```cron
0 3 * * * /home/<用户名>/ghostfolio/backup.sh >> /home/<用户名>/ghostfolio/backups/backup.log 2>&1
```

备份任务运行后，至少做一次完整性检查：

```bash
gzip -t backups/ghostfolio-YYYYMMDD-HHMMSS.sql.gz
gunzip -c backups/ghostfolio-YYYYMMDD-HHMMSS.sql.gz | head -20
```

只保留 VPS 本地的备份还不够。每月可以把最新的 `.sql.gz` 和 `.env` 复制到另一台受控设备，并再次执行 `gzip -t`。`.env` 包含完整密钥，备份文件必须限制权限，敏感副本宜加密保存，不能随数据库备份一起上传到公开存储。

真正可靠的备份还需要恢复演练。至少在测试环境中验证过数据库能够恢复，才知道备份文件不仅“存在”，而且确实可用。

## 八、升级与回退

升级按以下顺序进行：

1. 手工执行 `./backup.sh`，确认备份非空且通过 `gzip -t`。
2. 阅读目标版本的发布说明和迁移要求。
3. 修改 Compose 中的 Ghostfolio 镜像标签，例如从 `3.99.0` 改为经过确认的新版本。
4. 拉取镜像并只重建应用容器。
5. 检查日志、健康状态，再登录抽查持仓和交易记录。

```bash
docker compose pull ghostfolio
docker compose up -d ghostfolio
docker compose logs -f ghostfolio
```

回退不能只理解为改回旧镜像。数据库迁移可能已经改变表结构，必要时应使用升级前的数据库备份一起恢复。恢复会覆盖升级后写入的数据，操作前必须确认时间点，并保留当前状态副本。

## 九、可选：接入只读 Ghostfolio MCP

如果还希望让 OpenClaw 等客户端读取资产数据，可以在同一套 Compose 中增加 `ghostfolio-mcp`。这一层不是 Ghostfolio 运行的必需组件，不需要 AI 读取数据时可以完全跳过。

这里使用两类独立凭证：

| 变量 | 用途 |
|---|---|
| `GHOSTFOLIO_TOKEN` | MCP 服务访问 Ghostfolio，按所用 MCP 版本的认证要求配置 |
| `MCP_HTTP_BEARER_TOKEN` | OpenClaw 访问 MCP HTTP 接口，客户端与服务端必须一致 |

MCP Bearer Token 可以单独生成：

```bash
openssl rand -hex 32
```

将两个值追加到 `.env`，但不要提交或公开文件：

```ini
GHOSTFOLIO_TOKEN=<你的 Ghostfolio 凭证>
MCP_HTTP_BEARER_TOKEN=<刚生成的随机值>
```

在 `services:` 中追加服务，在顶层 `volumes:` 中追加 `ghostfolio_mcp_data`：

```yaml
  ghostfolio-mcp:
    image: ghcr.io/mhajder/ghostfolio-mcp:1.8.2
    container_name: ghostfolio-mcp
    restart: unless-stopped
    environment:
      GHOSTFOLIO_URL: http://ghostfolio:3333
      GHOSTFOLIO_TOKEN: ${GHOSTFOLIO_TOKEN}
      READ_ONLY_MODE: "true"
      MCP_TRANSPORT: http
      MCP_HTTP_HOST: 0.0.0.0
      MCP_HTTP_PORT: "8000"
      MCP_HTTP_BEARER_TOKEN: ${MCP_HTTP_BEARER_TOKEN}
    volumes:
      - ghostfolio_mcp_data:/data
    networks:
      - internal
      - nginx-proxy-manager_default
```

```yaml
volumes:
  ghostfolio_db_data:
  ghostfolio_redis_data:
  ghostfolio_mcp_data:
```

保持 `READ_ONLY_MODE` 为 `true`。MCP 服务同样不映射宿主机端口，只允许内部网络中的客户端访问。启动后检查容器状态和认证日志：

```bash
docker compose up -d ghostfolio-mcp
docker compose ps ghostfolio-mcp
docker compose logs --tail=50 ghostfolio-mcp
```

OpenClaw 容器也必须通过 `environment` 或 `env_file` 获得 `MCP_HTTP_BEARER_TOKEN`。在 OpenClaw 运行环境中注册服务器：

```bash
openclaw mcp add ghostfolio \
  --url http://ghostfolio-mcp:8000/mcp \
  --transport streamable-http \
  --header "Authorization=Bearer ${MCP_HTTP_BEARER_TOKEN}"
```

最后执行实时探测：

```bash
openclaw mcp doctor ghostfolio --probe
```

只有探测成功并列出工具，才说明 OpenClaw 到 MCP、Bearer 认证、MCP 到 Ghostfolio 的完整链路都已连通。失败时依次检查 Docker DNS、两个网络、Bearer Token 是否一致，以及 Ghostfolio 凭证是否有效。不同版本的 MCP 和 OpenClaw 可能调整参数，升级前仍需核对各自文档。

## 十、上线检查清单

- [ ] `.env` 权限为 `600`，真实密钥没有进入 Git、日志截图或公开文章。
- [ ] Ghostfolio 镜像已锁定版本，三个核心容器均为 `healthy`。
- [ ] Ghostfolio 没有发布宿主机端口，数据库与 Redis 只接入内部网络。
- [ ] NPM 能通过 `ghostfolio:3333` 访问后端，HTTPS 强制跳转正常。
- [ ] 首个账户为 `ADMIN`，安全令牌已妥善保存，公开注册已关闭。
- [ ] 基础货币和行情数据源已经用少量数据验证。
- [ ] 定时备份实际生成了文件，压缩包可读，并已做过恢复验证。
- [ ] 异地备份受到同等权限保护，升级前知道如何恢复到正确时间点。
- [ ] 如果启用 MCP，只读模式已开启，客户端与 MCP 使用独立认证凭证。

## 结语

这套方案的重点不是把三个容器启动起来，而是把边界划清楚：NPM 是唯一入口，数据库和 Redis 留在内网，密钥只存在于受控环境，备份要能够恢复，升级要保留回退路径。

完成这些之后，Ghostfolio 才不仅是一个能打开的网页，也是一套可以长期维护、迁移和审计的个人资产数据底座。
