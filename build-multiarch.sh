#!/usr/bin/env bash
# 一键构建 x86(amd64) 与 ARM(arm64) 双架构镜像
#
# 用法：
#   ./build-multiarch.sh
#   IMAGE_NAME=myrepo/random-photos TAG=v1 ./build-multiarch.sh
#
# 环境变量：
#   IMAGE_NAME  镜像名，默认 random-photos
#   TAG         标签前缀，默认 latest（产出 latest-amd64 / latest-arm64）
#   NODE_IMAGE  基础镜像，默认国内加速源；海外环境可设为 node:22-alpine
#
# 说明：
#   - 跨架构构建依赖 Docker Desktop 内置模拟（Rosetta/QEMU）；
#     Linux 主机需先安装 binfmt/QEMU（如 docker run --privileged --rm tonistiigi/binfmt --install all）
#   - 导出离线包：docker save random-photos:latest-amd64 -o random-photos-amd64.tar
#   - 指定架构运行：docker run --platform linux/amd64 ... random-photos:latest-amd64
set -euo pipefail
cd "$(dirname "$0")"

IMAGE_NAME="${IMAGE_NAME:-random-photos}"
TAG="${TAG:-latest}"
NODE_IMAGE="${NODE_IMAGE:-docker.m.daocloud.io/library/node:22-alpine}"

command -v docker >/dev/null 2>&1 || { echo "错误：未检测到 docker" >&2; exit 1; }

for arch in amd64 arm64; do
  echo "==> 构建 linux/${arch} → ${IMAGE_NAME}:${TAG}-${arch}"
  DOCKER_BUILDKIT=1 docker build \
    --platform "linux/${arch}" \
    --build-arg NODE_IMAGE="${NODE_IMAGE}" \
    -t "${IMAGE_NAME}:${TAG}-${arch}" \
    .
done

echo
echo "==> 构建完成，镜像架构如下："
docker image inspect "${IMAGE_NAME}:${TAG}-amd64" "${IMAGE_NAME}:${TAG}-arm64" \
  --format '{{index .RepoTags 0}}  {{.Os}}/{{.Architecture}}'