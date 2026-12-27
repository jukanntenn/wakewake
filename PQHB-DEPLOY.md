# pqhb 生产部署方案

## 决策

- prod 跑在赔钱云 NAT VPS `pqhb`（160.202.254.36），拓扑 = **cloudflared 隧道型**。
- 服务**零入站端口**：NAT 转发口 34483 仅做 SSH（ansible）；任何转发口都不得映射到服务端口。
- 唯一公网入口：`wakewake.online`（CF 橙云）→ tunnel CNAME，不指向盒子 IP。
- 源站防护构造性成立：无入站端口 + 容器仅回环发布（`loopback_publish: true`）→ 不存在绕过 CF 的直连路径。
- 全免费栈：CF Free（CDN/Tunnel/WAF/限流）+ B2 备份免费档 + 自持观测栈（frp 出站）。
- 回滚路径：DNS 切回 abj（abj 宿主网关原样保留）。

## 拓扑

```
访客 ──①──► CF 边缘（TLS/CDN/WAF/限流）◄──② 出站长连接──┐
            DNS: wakewake.online → tunnel CNAME         │ QUIC :7844/UDP，
                                                        │ 被封回退 TCP:443，纯出站
┌───────────────────────────────────────────────────────┴─┐
│ 赔钱云盒子 pqhb（160.202.254.36，NAT 后）                  │
│   cloudflared ──► 127.0.0.1:8449（docker 仅回环发布）      │
│     └─► wakewake 容器（s6）                               │
│           ├─ Caddy :8443 plain HTTP（静态前端 + 反代）      │
│           │      └─► backend :8080（API + SSE）           │
│           └─ postgres 容器（unix socket，不发布）           │
└─────────────────────────────────────────────────────────┘
```

访客流量经 ② 这条 cloudflared 主动拨出的已建连接逆向下行；CF 从不向盒子发起连接，NAT 挡不住、也无需端口转发。

## 免费额度（Cloudflare 官方文档）

- Tunnel：免费产品，带宽无计量；1000 条/账户；每 tunnel 25 replicas；路由 50k/账户。
- CF↔源站 read timeout **125s**（524）；write 30s；idle 900s；客户端 idle 400s。
- 上传 Free ~100MB；axum 默认 body 2MB 先到顶，本项目永不触界。
- Cache Rules 10 条 / WAF 限流 1 条（Free 上限，现有 CF 配置已按此设计）。
- 付费项仅 Argo Smart Routing，不购买。

## 兼容事实（已核实/已配置）

- SSE：backend ping 30s ≪ 125s；`flush_interval -1` + `X-Accel-Buffering: no` + h2c 已在 `routes.caddy`；SSE 恒 `DYNAMIC` 不缓存（正确行为）。
- `trusted_proxies` 已含 docker bridge 段（172.16/12）；`CF-Connecting-IP` 经 cloudflared 注入，`client_ip_header` 配置不变。
- CDN 深度依赖不变：Cache Rule（HTML shell 短 TTL）+ immutable 静态资源，`routes.caddy` 零改动。
- OTLP / Beszel / B2 备份 / kuma 心跳 / agent SSE 全部纯出站连接，NAT 无感，配置原样保留。
- 赔钱云重映射端口/换 IP：服务零感知，仅需改 `hosts.yml` 的 `ansible_port`。
- Bot Fight Mode 必须保持 OFF（会 challenge agent 的非浏览器 SSE）。

## 落地步骤

1. 前置核实（硬门槛）：`systemd-detect-virt` = **KVM**（LXC/OpenVZ 跑不了 Docker，一票否决）；`docker pull` 出站可达；内存 ≥2GB。
2. 预装（一次性，playbook 不管宿主）：Docker Engine + compose 插件、部署用户入 docker 组；cloudflared named tunnel（ingress → `127.0.0.1:8449`，跑 2 replicas，systemd 常驻）。
3. 仓库改造：`hosts.yml`（pqhb 入 prod 组 + `ansible_port: 34483`）；`host_vars/pqhb.yml`；`group_vars/prod/env.yml` 删 `gateway_*` / `cloudflare_cidrs`、加 `loopback_publish: true`（其余保留）；RFC + cloudflare.md / README 双语更新。
4. 发布：`ansible-playbook devops/ansible/deploy.yml -l prod`（无 become 任务，**不需要 -K**）；非 tag 提交点部署加 `-e verify_sha=no`。
5. 验证后切 DNS：cloudflare.md §8 全套（缓存契约 / SSE 30s ping / 直连不可达）。
6. 回滚 = DNS 切回 abj，秒级。

## 边界与风险

- SSE 扇出不可 CDN 缓存：每事件 × 连接数消耗盒子出口带宽——免费依赖的成本曲线由它决定。
- 100k 并发 SSE 目标的天花板在盒子（cloudflared 单进程 4 条 QUIC 多路复用，千~万级并发无虞；10 万级受 2GB 内存/单网卡限制）。
- cloudflared 常驻内存 ~100MB，2GB 预算内。
- 赔钱云与 CF Free 均无 SLA（后者与 abj 现状一致，风险未新增）。
