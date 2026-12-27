# RFC: agent 的飞牛 fnOS 应用中心包

Status: implemented

[English](2026-12-27-fnos-agent-package.md) | 中文

## Problem

agent 的两条获取路径——install.sh 一行命令与 Docker Hub 镜像——都假定用户有 shell 并熟悉 Docker。飞牛 fnOS NAS 是 WoL agent 天然的常驻主机，而它的用户通过应用中心以 `.fpk` 包安装软件，很多人从不打开 SSH；对这些人来说一行命令是条死路。平台对包的形态有硬约束：`.fpk` 归档由官方 fnpack 构建，以非 root 的包用户运行，未声明的端口不能监听，向导字段以环境变量注入生命周期脚本，Docker 应用由应用中心启停的 compose 文件驱动，商店审核拒绝 root 守护进程与未公开接口，包版本格式为 `x.y.z[-r]`。agent 本身已满足运行时约束——只出站、广播走 host 网络、多架构镜像——但仓库里没有任何东西产出包、把镜像钉到包版本、或把网页端的配对值带进安装过程。

## Decision

### 包形态：Docker 模板，无桌面入口

[`fnos/wakewake-agent/`](../../../../fnos/wakewake-agent/) 是包源：`manifest`（`platform=all`、`os_min_version=1.2.0`、`ctl_stop=true`、`checkport=false` 且无 `service_port`、`disable_authorization_path=true`）、`config/privilege`（`run-as=package`）、`config/resource`（`docker-project`）、`app/docker/docker-compose.yaml`、`wizard/install` 与 `wizard/config`、`cmd/` 生命周期脚本，以及由 [`fnos/make-icons.py`](../../../../fnos/make-icons.py) 从品牌标识生成的两张图标。没有 `app/ui/`：agent 没有用户界面，配置通过应用中心的应用设置页由 `wizard/config` 完成。compose 文件是 [agent-distribution](../../../../specs/backend/agent-distribution.zh.md) 里 Docker 路径契约的声明式版本——`network_mode: host`、`restart: unless-stopped`、`WAKEWAKE_HOME=/data`、`${TRIM_PKGVAR}/data:/data`、`container_name: wakewake-agent`。

### 配对值经 env 文件传递，不走 compose 插值

安装向导收集 `wizard_server_url` 与 `wizard_pairing_code`。飞牛文档保证向导字段以环境变量到达生命周期脚本；compose 运行器是否也拿到它们并无文档。因此 `cmd/common` 把它们渲染进 `${TRIM_PKGVAR}/agent.env`（0600，内含配对码），compose 通过 `env_file` 加载该文件。空值绝不覆盖已有文件，所以升级与配置回调可以在没有向导输入时运行；文件缺失时 `cmd/main start` 以用户可见的消息失败；`uninstall_callback` 删除该文件，`key.pem` 交给 fnOS 自身的 `var` 保留策略。

### 镜像 tag 等于包版本；占位符在构建时渲染

仓库副本在 `manifest` 与 compose 文件中保留 `@WAKEMAKE_VERSION@`。[`fnos/build-fpk.sh`](../../../../fnos/build-fpk.sh) 渲染一份临时副本，在 `umask 022` 下运行 fnpack，输出 `fnos/dist/wakewake-agent-<version>[-unsigned].fpk` 及其 `.sha256`。包版本就是 agent 镜像 tag，因为 `docker-publish.yml` 从同一个 git tag 发布该 tag：商店升级就是一个指向新精确镜像的新包，绝不是 `latest`。fnpack 1.3.4 只接受 `x.y.z[-r]`，因此预发布 tag（`v0.1.3-rc.1`）只发镜像，脚本在 fnpack 运行前就拒绝这类版本。

### CI：fpk 任务放在 release.yml；签名可选且命名明确

[`.github/actions/setup-fnpack`](../../../../.github/actions/setup-fnpack/action.yml) 安装按 SHA-256 钉死的 fnpack 1.3.4（仅 Linux x86_64 runner），并在 `FNOS_DEVELOPER_KEY` 与 `FNOS_DEVELOPER_CERT` 同时存在时导入开发者证书。[`release.yml`](../../../../.github/workflows/release.yml) 的 `fpk` 任务等待 `jukanntenn/wakewake-agent:<version>` 在 Docker Hub 上出现，构建包，并上传到该工作流自己创建的 GitHub Release。缺少密钥时以 `--nosign` 构建并命名为 `-unsigned`：可用于应用中心手动安装，不可能被误当成可提交的包。

### Agents 页：第三个标签放两个向导值

agents 页的命令卡在 Linux 与 Docker 之外新增 `fnOS` 标签：一段带 GitHub Releases 链接的三步说明，以及向导要填的两个值——服务器地址（`window.location.origin`）与配对码——各自带复制按钮；机制见 [agent-onboarding](../../../../specs/frontend/agent-onboarding.zh.md)。各复制块的勾选态共用一个 `useTransientFlag` hook，而不是每个标志一个 effect。

## Verification

`fnos/build-fpk.sh --nosign 0.1.3` 在 fnpack 1.3.4 下通过其文件校验；归档包含带 fnpack 追加的 `checksum` 行的规范化 manifest、`app.tgz`（compose 文件与 `config/`）、`cmd/`、`wizard/` 与两张图标，所有条目为 0755 或 0644。脚本在 fnpack 运行前拒绝 `0.1.3-rc.1`。`agent page.test.tsx` 覆盖 fnOS 标签（值渲染、无命令行、逐值复制）；`pnpm lint`、`typecheck`、`test:run` 通过。`release.yml` 的 `actionlint` 干净。本变更未验证的部分——手边没有 fnOS 设备：fnOS compose 运行器下的 host 网络、向导值向 `install_callback` 的注入、`config_callback` 之后的重启语义、以及商店审核——由 [devops/fnos-app.md](../../../../devops/fnos-app.zh.md) 作为真机清单承载。

## Alternatives considered

**原生二进制包（musl 二进制放进 `app.tgz`，`cmd/main` 看护进程）。** 放弃：每种架构要各出一个包（`x86`、`arm`），还要 PID 与日志管理脚本，运行时也与已文档化的 Docker 路径分叉；Docker 模板基于 Docker 路径已经在发的同一个镜像产出一个 `platform=all` 的包。接受的代价：Docker 应用依赖 fnOS 的 Docker 已安装并初始化——否则应用中心拒绝安装——这正是 fnOS 用户的常规路径。

**在 compose 的 `environment` 里直接引用 `${wizard_*}`。** 放弃：无文档保证，未被替换的变量会变成空的服务器地址，agent 失败却给不出可读原因；env 文件只依赖有文档的行为。

**浮动的 `latest` 镜像 tag。** 放弃：商店升级变成空操作，审核看到不可预测的网络行为，一个坏掉的 `latest` 不经包版本变化就能触达所有安装。

**独立的 `fnos-release.yml` 工作流。** 放弃：两个工作流争夺 GitHub Release 的所有权；包属于创建 Release 的 `release.yml`，它唯一的工作流间依赖（镜像 tag）用一个等待步骤解决。

**把预发布版本映射为 `0.1.3-1` 来发预发布包。** 放弃：fnOS 把 `0.1.3-1` 排在 `0.1.3` 之后，测试者无法从候选版包升级到正式版包；预发布只发镜像。

**缺少签名密钥时让任务失败。** 放弃：开发者证书就位之前流水线无法演练；命名明确的 `-unsigned` 产物服务应用中心手动安装，也不会被误提交。

**以社区商店（conversun/fnos-apps、FnDepot）作为分发渠道。** 推迟而非拒绝：官方应用中心是主渠道，社区商店重打包上游发布，之后可以直接采用已发布的包，不需要第二个真相源。

**接入统一网关复用 NAS 登录态的入口。** 放弃：agent 没有 HTTP 面，Web UI 是公网服务而不是托管在 NAS 上的页面。

**公网 Web UI 的"飞牛账号登录"。** 推迟：飞牛没有面向第三方的身份提供者——只有 NAS 范围的统一网关头与其 CLI 的设备授权流，且都绑定单台 NAS——外部身份模型等待平台能力，不靠猜测先建。

## Consequences

fnOS 用户获得应用中心路径——安装、从 agents 页粘贴两个值、启动——无需 shell，agents 页在全部 8 个 locale 中承载它。代价：每个正式版多一件产物；在第一个可提交的包之前要先管理两个仓库密钥（`FNOS_DEVELOPER_KEY`、`FNOS_DEVELOPER_CERT`）；依赖 fnOS 的 Docker；修改设置后仍需重启应用，因为 `config_callback` 自己无法重启容器。真机验证与商店提交仍然未完成，见 [devops/fnos-app.md](../../../../devops/fnos-app.zh.md)。
