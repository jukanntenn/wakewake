# 飞牛 fnOS 应用中心包（wakewake-agent）

[English](fnos-app.md) | 中文

agent 的飞牛 fnOS 包如何构建、在真机上测试、在 CI 中签名并提交到应用中心。包的机制与不变量见 [agent-distribution](../specs/backend/agent-distribution.zh.md)；决策及其击败的备选见 [RFC](../.agents/rfcs/implemented/feature/2026-12-27-fnos-agent-package.zh.md)。包源：[`fnos/wakewake-agent/`](../fnos/wakewake-agent/)；构建入口：[`fnos/build-fpk.sh`](../fnos/build-fpk.sh)。

## 前置条件

- **fnpack 1.3.4**，官方打包工具（<https://developer.fnnas.com/docs/cli/fnpack/>）：下载 `fnpack-1.3.4-linux-amd64`，`chmod +x`，放进 `PATH` 或用 `FNPACK` 指向它。
- **一台 fnOS 测试机**（或 x86 虚拟机），fnOS ≥ 1.2.0，已安装并初始化 Docker 应用，并有管理员账号。本包是 Docker 应用，Docker 未初始化时应用中心拒绝安装。
- **仅提交时需要**：<https://developer.fnnas.com/console> 的开发者账号（人工审核 + 实名认证）与开发者证书。本地生成私钥与 CSR，只上传 CSR，下载证书后一并导入：

  ```bash
  openssl req -new -newkey rsa:2048 -nodes -keyout developer.key -out developer.csr -subj "/CN=fnOS Development/O=fnOS/OU=P1"
  # upload developer.csr in the developer center, download developer.crt
  fnpack cert import -key ./developer.key -crt ./developer.crt
  fnpack cert status
  ```

  私钥绝不进入仓库或包；CI 以 `FNOS_DEVELOPER_KEY` 密钥接收它。

## 本地构建

```bash
python3 fnos/make-icons.py                              # only when the brand mark changes
FNPACK=/path/to/fnpack fnos/build-fpk.sh --nosign 0.1.3  # → fnos/dist/wakewake-agent-0.1.3-unsigned.fpk + .sha256
FNOS_DEVELOPER_KEY=… FNOS_DEVELOPER_CERT=… fnos/build-fpk.sh 0.1.3   # signed: wakewake-agent-0.1.3.fpk
```

版本就是 compose 文件钉住的 agent 镜像 tag。fnpack 只接受各段为整数的 `x.y.z[-r]`，因此 `0.1.3-rc.1` 这类 SemVer 预发布会在 fnpack 运行前被拒绝：预发布 tag 发镜像，正式版 tag 发镜像和包。无签名包只用于应用中心手动安装，不能提交。

## 真机测试

1. 安装：应用中心 → **手动安装** → 选 `.fpk`（无签名包会提示"未经验证"）。NAS 上的脚本化途径：`appcenter-cli install-fpk wakewake-agent-0.1.3.fpk --env wizard.env`，env 文件里写 `wizard_server_url=…` 与 `wizard_pairing_code=…`；或官方 `fnos-cli` 走 HTTPS：`fnos-cli app install-fpk ./wakewake-agent-0.1.3.fpk --volume-id <id> --dry-run --yes`，无签名包再带 `--accept-package-risk <fingerprint>` 重跑。
2. 在安装向导中粘贴 Web 端 agents 页 **fnOS** 标签里的两个值（服务器地址与配对码），然后启动应用。agents 页在下一次 5 秒轮询时变为在线。
3. 逐项过一遍真机清单——这些是构建证明不了的行为：
   - **host 网络**：容器以 `network_mode: host` 运行，从 Web UI 发起的唤醒能到达局域网设备（bridge 网络下的 agent 会报成功但什么都收不到；`wakes.source_ip` 是排查依据）。
   - **向导注入**：`install_callback` 写出了 `<var>/agent.env`，两个值齐全且权限 0600。
   - **状态**：在应用中心停止再启动应用，`cmd/main status` 随之变化（应用卡片的运行/停止显示正确）。
   - **修改设置**：在应用设置向导改值并重启应用后以新配对码重新配对；向导提交空字段时文件不被覆盖。
   - **升级与卸载**：用下一个 `.fpk` 覆盖安装保留配对；卸载删除 `agent.env`，`key.pem` 留在 `var`。
   - **日志**：NAS 上 `docker logs wakewake-agent`；应用自身没有 UI。

## CI 与签名密钥

[`release.yml`](../.github/workflows/release.yml) 在每个 `v*` tag 创建 Release 之后运行 `fpk` 任务：等待 `jukanntenn/wakewake-agent:<version>` 出现（由 `docker-publish.yml` 并行发布），通过 `fnos/build-fpk.sh` 构建，把 `.fpk` 与 `.sha256` 上传到 Release。预发布 tag 跳过该任务。[`.github/actions/setup-fnpack`](../.github/actions/setup-fnpack/action.yml) 安装的 fnpack 按版本**和** SHA-256 双重钉死；升级时两个输入一起改。

在第一个可提交的包之前设置两个仓库密钥：`FNOS_DEVELOPER_KEY` 与 `FNOS_DEVELOPER_CERT`，各存 PEM 文本。任一缺失时任务构建 `-unsigned` 包并在日志中说明。

## 提交到应用中心

使用正式版 Release 中的签名包（绝不用 `-unsigned` 的）。在开发者中心创建应用，为每个平台上传 `.fpk`（`platform=all` 只有一个包），并准备好：真实流程的截图（安装向导、Web 端 agents 页在线状态）、来自 manifest 的介绍，以及审核说明——agent 不开放端口、只向用户配置的服务器发送流量、不含第三方 SDK、遵循 AGPL-3.0 且源码在 <https://github.com/jukanntenn/wakewake>。审核通过后版本停在"待发布"状态，直到点击**发布上线**。更新重复同一循环：新的正式版 tag 产出新的签名包，作为新版本上传。
