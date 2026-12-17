---
title: "Beszel 部署与 OpenClaw 打通记录"
date: 2026-12-17T23:33:49+08:00
draft: false
slug: "beszel-server-monitoring"
categories: ["工具"]
tags: ["Beszel", "Docker", "Docker Compose", "Nginx Proxy Manager", "自托管", "监控"]
images: ["images/beszel.png"]
hideCover: true
summary: "Netdata 在我的小 VPS 上稳定吃着 300MB 内存，换成 Beszel 之后 Agent 只要 18MB。这篇记录 Docker 部署、Unix Socket 组网、NPM 反代，以及接入 OpenClaw 做周报和告警的过程，顺带把踩过的坑都摊开来。"
---

说起来有点惭愧，我这台 VPS 的内存并不紧张，但每次开 `docker stats`，Netdata 那一行 300MB 出头的占用总让我心里不舒服。机器上跑的东西没几个，一个监控把自己喂成大户，多少有点本末倒置。

后来刷到 Beszel，官方页面上写着 Agent 大约 18MB，Hub 也极轻。我半信半疑地试了一下——跑起来之后 `docker stats` 里确实就这个量级，服气。Docker 容器、磁盘、网络这些我日常想看的东西它也都有，索性把 Netdata 干掉了。

先看结果。这是换完之后的监控面板，CPU、系统负载、内存、SWAP 一屏看全：

![Beszel 监控面板：newVPS 已在线 49 天，页面展示 CPU 使用率、系统负载、内存和 SWAP 的实时曲线](images/beszel.png "Beszel 面板：CPU、系统负载、内存和 SWAP")

这篇文章以我自己 VPS 上的实际配置为准：Ubuntu 24.04、Docker Compose、Nginx Proxy Manager（下文简称 NPM）。域名和密钥都是占位，别把真实凭据写进公开文章或者 Git 仓库。

## 最终的架构

一句话概括：Hub 藏在内网里，NPM 负责 HTTPS，Agent 走 Unix Socket，OpenClaw 拿只读账号定期来读数据。

```text
浏览器 / 周报接收端
  | HTTPS
Nginx Proxy Manager
  | http://beszel:8090 + WebSocket
Beszel Hub（不映射公网端口）
  | 共享 Unix Socket: /beszel_socket/beszel.sock
Beszel Agent（host 网络，采集宿主机和 Docker）

OpenClaw Gateway --> 同一内网 HTTP 只读 API --> Beszel Hub
```

整个方案最舒服的一点是 Hub 不直接对外开端口，`8090` 只在 Docker 内网里活着，对外只有 NPM 挂了证书的域名这一条路。

## 部署 Beszel

目录用 `/opt/beszel`，普通用户权限就够，全程不需要 sudo。`docker-compose.yml` 大致长这样：

```yaml
services:
  beszel:
    image: henrygd/beszel:latest
    container_name: beszel
    restart: unless-stopped
    env_file:
      - .env
    volumes:
      - ./beszel_data:/beszel_data
      - ./beszel_socket:/beszel_socket
    networks:
      - nginx-proxy-manager_default

  beszel-agent:
    image: henrygd/beszel-agent:latest
    container_name: beszel-agent
    restart: unless-stopped
    network_mode: host
    volumes:
      - ./beszel_agent_data:/var/lib/beszel-agent
      - ./beszel_socket:/beszel_socket
      - /var/run/docker.sock:/var/run/docker.sock:ro
    environment:
      LISTEN: /beszel_socket/beszel.sock
      KEY: ${KEY}
      TOKEN: ${TOKEN}

networks:
  nginx-proxy-manager_default:
    external: true
```

两个细节值得说一下。第一，Hub 直接接入了 NPM 的外部网络 `nginx-proxy-manager_default`，这样 NPM 反代时可以直接写容器名，不用暴露端口。第二，Agent 用的是 `network_mode: host`，和 Hub 之间不走 TCP，而是共享一个 Unix Socket：两边都把 `./beszel_socket` 挂到容器内的 `/beszel_socket`，Agent 监听 `/beszel_socket/beszel.sock`。对单机部署来说，这样比端口暴露干净得多。

`.env` 一开始可以留空，`KEY=` 和 `TOKEN=` 先放着：

```text
KEY=
TOKEN=
```

然后：

```bash
docker compose up -d
docker compose ps
```

等 NPM 反代配好之后，打开域名创建管理员账号，接着在面板里添加本机系统。这里有个容易犯迷糊的地方：**Host/IP 不填 IP，填 Socket 路径** `/beszel_socket/beszel.sock`。系统加上之后，面板会把 Public Key 和 Token 给你，复制回去填进 `.env`，再重启 Agent：

```bash
docker compose up -d beszel-agent
```

## NPM 反代

NPM 这边没什么花活，但有一个必须开的开关：

```text
Domain:           beszel.你的域名.com
Scheme:           http
Forward Hostname: beszel     # 直接写容器名
Forward Port:     8090
Websockets Support: ON       # 必须开
```

SSL 走 Let's Encrypt，申请完顺手把 Force SSL 打开。配置完记得看一眼页面上的曲线是不是实时刷新的——如果数据是死的、只偶尔跳一下，十有八九就是 WebSocket 没开。

## 给 OpenClaw 开只读账号

我的 VPS 上跑着 OpenClaw，目标是让它每周一早上九点给我发一份服务器周报，平时出问题立刻告警。当然不能把管理员账号塞给它，我给它专门开了一个只读账号。

访问 `https://beszel.你的域名.com/_/` 进入 PocketBase 管理后台（Beszel 底层就是 PocketBase）。在 `users` 集合新建账号，勾上 `verified`，角色设为 `readonly`。

然后是关键的一步，也是我踩的第一个大坑：光有账号还不够，**系统列表默认对这个账号不可见**。要在 `systems` 集合里打开对应系统的记录，找到 `users` 字段，把这个只读账号手动加进去。只共享必要的系统，不启用全局共享。

## 密码怎么交给 OpenClaw

一开始我图省事，在 OpenClaw 的弹窗里直接填了邮箱和密码。后来想明白了不对劲：这种弹窗式的受保护凭据存储在当前运行方式下并不安全，后来这个功能自己也被删掉了。与其依赖不靠谱的通道，不如交给 Docker 原生的 secrets 机制。

先在 `/opt/openclaw` 下建 secrets 文件。用交互式输入，不进 shell 历史：

```bash
cd /opt/openclaw
mkdir -p secrets
chmod 700 secrets

read -rp "Beszel email: " BESZEL_EMAIL
printf '%s\n' "$BESZEL_EMAIL" > secrets/beszel_email
unset BESZEL_EMAIL

read -rsp "Beszel password: " BESZEL_PASSWORD; echo
printf '%s\n' "$BESZEL_PASSWORD" > secrets/beszel_password
unset BESZEL_PASSWORD

chmod 600 secrets/beszel_email secrets/beszel_password
```

再改 `docker-compose.yml`：

```yaml
services:
  openclaw-gateway:
    environment:
      BESZEL_EMAIL_FILE: /run/secrets/beszel_email
      BESZEL_PASSWORD_FILE: /run/secrets/beszel_password
    secrets:
      - beszel_email
      - beszel_password

secrets:
  beszel_email:
    file: ./secrets/beszel_email
  beszel_password:
    file: ./secrets/beszel_password
```

重建容器之后验证挂载是否生效。注意只检查文件和变量名存在，**不要 cat 密码**：

```bash
docker compose config > /dev/null && echo OK
docker compose up -d
docker compose exec openclaw-gateway sh -c 'ls -l /run/secrets && env | grep BESZEL'
```

OpenClaw 自己写了一个只读脚本 `beszel_read.py`，走内部网络访问 `http://beszel:8090`。先手动验证 `/api/health` 返回 200、登录成功、能读到共享系统的容器统计，然后配了每周一的定时任务。任务逻辑定死三条：没异常发周报；有异常立刻告警；脚本读取失败也告警。宁可误报，不能静默——监控工具自己挂了却不吭声，是最坑人的故障形态。

## 踩过的坑

**坑 1：Agent 一直 Restarting。** 起容器时 `.env` 里 `KEY` 和 `TOKEN` 还是空的，Agent 认证失败起不来。日志里翻了一圈才反应过来是顺序反了：应该先在面板里添加系统、拿到 Public Key 和 Token，回填 `.env` 再重启 Agent。我一开始是想当然地"先把容器跑起来再说"。

**坑 2：导出的 config.yml 别乱放。** Beszel 会提示"未在 config.yml 中定义的客户端将被删除"，看着吓人。实际规则是：只有当你把 `config.yml` 放进 `beszel_data` 目录时，它才会成为权威配置来源；单纯点"导出配置"只是展示和备份，安全的。但如果你手滑把导出文件存进了数据目录，下次重启就会以它为准，把 Web UI 里手动添加的系统覆盖掉。备份文件放外面，别放进去。

**坑 3：ClawHub 上的 Skill 不装。** 我本来想偷懒装一个现成的 `@karakuscem/beszel-check`，安全验证直接返回 `fail / suspicious`，置信度还挺高。自己看了下代码：它通过 HTTP 明文发登录密码，实际用的环境变量名跟方案也对不上。这种东西装上去纯属给自己埋雷，最后还是让 OpenClaw 自己写了个只读脚本，逻辑简单，看得见摸得着。

**坑 4：只读账号能登录但什么都看不到。** 症状是 API 登录成功，系统列表和容器统计全是空的。不是 bug，是权限模型：PocketBase 里要把系统记录的 `users` 字段加上这个账号，才可见。就是上面提到的那个坑，单独拎出来是因为当时排查了挺久，别浪费时间。

## 运维约定

折腾完之后给自己立了几条规矩，也算收个尾：

- Hub 的 `8090` 不映射公网，只有 NPM 的 HTTPS 一条路；NPM 反代必须开 Websockets。
- OpenClaw 只用专用只读账号，只共享必要系统。
- 密码只存 Docker secrets 文件，权限 `600`，目录 `700`，不进 shell 历史、聊天记录和脚本。
- 导出的 `config.yml` 存到外部做备份，不放进 `beszel_data`。
- 周报逻辑必须区分三种状态：正常、异常告警、脚本失败告警，任何一种失败都不能静默。

清理旧监控的时候也顺手记一笔：删 Netdata 的容器和卷之前，先用 `docker inspect` 看清挂载和 compose 归属；`/host/proc`、`/host/sys` 这些只读 bind mount 对应的是宿主机系统目录，千万别动；清理阶段也管住手，不要随手 `docker system prune -a` 或者 `docker network prune`，我机器上 OpenClaw 和 NPM 都活着，一梭子下去全是连带伤害。

从 Netdata 迁到 Beszel，最大的收获其实是心态上的：监控不该是机器上的另一头大象，轻量、够用、坏了会喊，比什么都要强。
