+++
title = "重启配置VPS"
date = '2025-11-15T22:24:13+08:00'
draft = false
slug = 'zhongqipeizhivps'
url = '/2025/11/zhongqipeizhivps/'
categories = ["拾遗"]
tags = ["AI", "docker", "WordPress", "技术"]
+++
看到有价格低的VPS，配置虽然略有降低，但也足够我使用了。菜鸟如我，每次配置都要重新学习很多东西，这一次最大的不同，就是有了AI工具。我主要用的是Google Gemini和ChatGPT。两者直接做比较的话，后者更好用一些。

以前配置、部署各种应用，都是找文章，一步一步跟着做。报错了，在上网搜索这个问题有没有其他人遇到过。这次，跟着AI一步一步做，报错了就直接把信息扔给AI工具，AI工具就会给出分析和解决方法。

以下配置过程，做个记录。详细过程问AI，真的比看文章强多了。

## 系统配置

VPS的配置为3核心，8GB内存，对我来说绰绰有余。

系统方面安装了Ubuntu 24.04.3 LTS，之后就是一些常规的配置：

- 用户配置：修改root账户密码，添加新用户（adduser），添加到sudo组(usermod)
- 修改SSH配置文件：修改为非默认端口，禁止root远程登陆。
- 配置防火墙，打开常用端口（80,443）和SSH的非默认端口
- 修改时区：timedatectl set-timezone Asia/Shanghai

## 服务部署

这部分都是基于Docker来部署的，这样安装、维护和卸载。

- Docker：安装参考<https://docs.docker.com/engine/install/ubuntu/>。另外，还有安装Docker Compose，方便AI工具在部署其它服务的适合对选项进行调整和说明。
- Portainer：用于对Docker部署服务的管理，安装可以参考 <https://docs.portainer.io/start/install-ce/server/docker/linux>
- Nginx Proxy Manager：跟安装Nginx相比方便很多，不用在服务器上nano配置文件啦！也是使用Docker部署，部署后，其它Docker部署的服务需要使用反向代理的话，就有加入NPM的网络，这个部署方式和网络的名称要告诉AI，否则AI不知道怎么进行配置。
- Wordpress：本来也想换个博客平台试试，无奈不成功，再次验证了wordpress真香定律。
- Netdata：服务器监控
- Flare：网页导航
