#!/usr/bin/env bash
# 用官方 fnpack 构建 wakewake-agent 的飞牛应用包（.fpk）——流程与上架步骤见 devops/fnos-app.md。
#
#   fnos/build-fpk.sh [version]                 # 版本默认取最近 git tag（去掉 v 前缀）
#   FNPACK=/path/to/fnpack fnos/build-fpk.sh      # 指定 fnpack（默认取 PATH 中的 fnpack）
#   FNOS_DEVELOPER_KEY=… FNOS_DEVELOPER_CERT=… fnos/build-fpk.sh
#                                               # 开发者证书签名（CI release.yml 与正式提交用）
#   fnos/build-fpk.sh --nosign [version]        # 无签名调试包，产物名带 -unsigned，不能上架
#
# 仓库副本保留 @WAKEMAKE_VERSION@ 占位符，渲染只在临时目录里进行：
# 包版本 == agent 镜像 tag（docker-publish.yml 随同一 git tag 发布），
# 应用中心升级 = 新 fpk + 新的精确镜像 tag，不浮动。
# fnpack 1.3.4 只接受 x.y.z[-r]（纯整数），SemVer 预发布（0.1.3-rc.1）不产 fpk：
# 预发布 tag 只发镜像，fpk 随正式版 tag 产出。
set -euo pipefail

here="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
src="${here}/wakewake-agent"
fnpack="${FNPACK:-fnpack}"

version=""
sign=1
for arg in "$@"; do
    case "${arg}" in
        --nosign) sign=0 ;;
        -h | --help) sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
        *) version="${arg}" ;;
    esac
done
if [ -z "${version}" ]; then
    version="$(git -C "${here}" describe --tags --abbrev=0 2>/dev/null | sed 's/^v//')"
fi
if ! printf '%s' "${version}" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+(-[0-9]+)?$'; then
    echo "error: fnpack accepts x.y.z[-r] only (integers); '${version}' is not a stable version — prerelease tags publish images only" >&2
    exit 1
fi
command -v "${fnpack}" >/dev/null 2>&1 || { echo "error: fnpack not found (set FNPACK=/path/to/fnpack)" >&2; exit 1; }

work="$(mktemp -d)"
trap 'rm -rf -- "${work}"' EXIT
pkg="${work}/wakewake-agent"
cp -a "${src}" "${pkg}"
# 归档内权限与构建机的 umask 无关：目录/脚本 0755，其余文件 0644（fnOS 以包用户执行 cmd/*）。
chmod -R u+rwX,go+rX "${pkg}"
chmod 755 "${pkg}"/cmd/*
find "${pkg}" -type f \( -name manifest -o -name '*.yaml' \) -exec sed -i "s/@WAKEMAKE_VERSION@/${version}/g" {} +
if grep -rq '@WAKEMAKE_VERSION@' "${pkg}"; then
    echo "error: unrendered placeholder left in the package" >&2
    exit 1
fi

# fnpack 把 <appname>.fpk 写进工作目录，所以先进入渲染后的包目录再构建；
# 它的进度输出改到 stderr——stdout 只留产物路径，方便 CI 捕获。
if [ "${sign}" -eq 1 ]; then
    if [ -z "${FNOS_DEVELOPER_KEY:-}" ] || [ -z "${FNOS_DEVELOPER_CERT:-}" ]; then
        echo "error: FNOS_DEVELOPER_KEY / FNOS_DEVELOPER_CERT not set (use --nosign for a debug package)" >&2
        exit 1
    fi
    (umask 022 && cd "${pkg}" && "${fnpack}" build --key "${FNOS_DEVELOPER_KEY}" --cert "${FNOS_DEVELOPER_CERT}" >&2)
    suffix=""
else
    (umask 022 && cd "${pkg}" && "${fnpack}" build --nosign >&2)
    suffix="-unsigned"
fi

out="${here}/dist"
mkdir -p "${out}"
artifact="wakewake-agent-${version}${suffix}.fpk"
mv "${pkg}/wakewake-agent.fpk" "${out}/${artifact}"
(cd "${out}" && sha256sum "${artifact}" > "${artifact}.sha256")
echo "${out}/${artifact}"
