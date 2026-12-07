# 随机照片（random-photos）

从一个或多个指定目录随机抽取一张照片浏览，支持在当前照片前后滑动查看、缩放、重命名、删除（移入系统废纸篓）、在访达中定位。面向 1 万～10 万张级别的大目录做了低资源占用设计。

## 功能特性

- 随机抽取 + 前后滑动浏览，支持时间/名称四种排序，切换排序不丢失当前位置。
- PhotoSwipe 大图查看：滚轮/双指缩放、拖拽平移、双击放大。
- 多照片目录：页面「设置」里增删目录，或用 `RP_PHOTO_DIR` 一次指定多个。
- 文件管理：重命名（保留扩展名、拒绝重名）、删除（移入系统废纸篓可恢复）、macOS 访达定位。
- 增量索引：首次扫描后由文件监听自动更新，无需重复全量扫描。
- 可选密码登录：设置 `RP_PASSWORD` 即启用，适合局域网/NAS/公网部署。
- Docker 一键部署，支持 x86 + ARM 双架构镜像。

## 技术栈

- 后端：Node.js（≥22.5，使用内置 SQLite）+ Express + sharp（缩略图）+ chokidar（目录监听）+ trash（废纸篓）
- 前端：原生 JS + Vite + PhotoSwipe 5（MIT 开源看图组件）

## 大目录下的资源控制

- 索引只存元数据（路径/文件名/大小/修改时间），不读图片内容。2 万条约 3.8 MB，10 万条约 20 MB。
- 随机 = 索引内随机下标查询，实测 0.04 ms/次，与目录大小基本无关。
- 排序窗口查询实测 <1 ms/次；前端只维护当前照片前后几十条的滑动窗口，滑到边缘再向服务端延伸。
- 缩略图按需生成 + 磁盘缓存（最多 4 个并发），不预生成全量；原图按需流式读取。
- PhotoSwipe 只保留当前 ±2 张幻灯片在内存中。
- 首次扫描分批写入并让出事件循环；之后由 chokidar 增量监听增删改，无需重复全量扫描。

## 快速开始（本机）

```bash
npm install
npm run build
npm start
# 打开 http://localhost:8321，在「设置」里填写照片目录的绝对路径（可点「＋ 添加目录」配置多个）
```

演示数据（可选）：

```bash
node test/gen-photos.mjs data/test-photos 24
RP_PHOTO_DIR="$PWD/data/test-photos" npm start
```

## 部署到服务器 / NAS

要求：Node.js ≥ 22.5（内置 SQLite 为实验特性，启动时的警告可忽略）。

```bash
npm install
npm run build
PORT=8321 RP_PASSWORD=你的密码 RP_PHOTO_DIR=/volume1/photos npm start
```

- 设置 `RP_PASSWORD` 后所有接口需要登录（浏览器会弹出密码框），建议公网/局域网共享时务必设置。
- 照片目录在服务器上时，「定位文件」（访达）按钮自动隐藏；删除仍为移入服务器系统的废纸篓（Linux 为 XDG 回收站）。
- 建议用 Docker Compose（见下节）或 systemd / pm2 保持常驻；反向代理（HTTPS）时登录 Cookie 会自动附加 Secure。
- 运行数据（配置、索引、缩略图缓存）默认在 `data/`，可用 `RP_DATA_DIR` 改到别处。

## Docker 部署（推荐）

要求：已安装 Docker 与 Docker Compose。镜像基于 `node:22-alpine` 多阶段构建（前端构建产物 + 仅生产依赖），以非 root 用户运行。

```bash
cp .env.example .env   # 按需修改 RP_PASSWORD、RP_PHOTO_HOST_DIR 等
docker compose up -d --build
# 打开 http://localhost:8321
```

- `RP_PHOTO_HOST_DIR`：宿主机照片目录，挂载到容器内 `/photos`（默认 `./data/test-photos` 演示目录）。只读浏览可在 `docker-compose.yaml` 的该挂载末尾加 `:ro`。
- `RP_PORT`：宿主机映射端口，默认 8321；容器内监听端口固定 8321。
- `RP_PASSWORD`：访问密码，局域网/公网部署务必设置；`RP_PHOTO_DIR`、`RP_THUMB_SIZE` 含义见下方环境变量表。
- 运行数据（配置/索引/缩略图缓存）挂载在宿主机 `./data`（容器内 `/data`），重建容器不丢失。
- 多个照片目录：在 `docker-compose.yaml` 中增加挂载，并把 `RP_PHOTO_DIR` 用 `:` 分隔（如 `/photos:/photos2`）；也可启动后在页面「设置」里填写容器内路径。
- 容器内删除照片走 Linux 回收站（XDG），文件需位于照片目录所在挂载卷内才可恢复；「定位文件」按钮在容器（Linux）中自动隐藏。
- 常用命令：`docker compose logs -f` 查看日志；`docker compose down` 停止（数据卷保留）；更新代码后 `docker compose up -d --build` 重建。

### 双架构镜像（x86 + ARM）

```bash
./build-multiarch.sh    # 一键产出 random-photos:latest-amd64 与 latest-arm64
```

- 跨架构构建依赖 Docker Desktop 内置模拟（Rosetta/QEMU）；Linux 主机需先安装 binfmt/QEMU。
- 基础镜像默认走国内加速源；海外环境用 `NODE_IMAGE=node:22-alpine ./build-multiarch.sh`。
- 自定义名称/标签：`IMAGE_NAME=xxx TAG=v1 ./build-multiarch.sh`；导出离线包：`docker save random-photos:latest-amd64 -o random-photos-amd64.tar`。

## 环境变量

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `PORT` | 8321 | 监听端口 |
| `HOST` | 0.0.0.0 | 监听地址 |
| `RP_PASSWORD` | 空 | 访问密码；空则不鉴权（仅建议本机使用） |
| `RP_PHOTO_DIR` | 空 | 初始照片目录，可用系统路径分隔符（macOS/Linux 为 `:`）指定多个；也可在页面设置 |
| `RP_DATA_DIR` | ./data | 配置/索引/缩略图缓存目录 |
| `RP_THUMB_SIZE` | 512 | 缩略图最长边像素 |

## 使用说明

- 「随机一张」或空格键：随机抽取一张。
- ‹/› 按钮或左右方向键：按当前排序前后切换；进入查看器后可直接左右滑动/拖动。
- 「查看大图」或 Enter / 点击图片：打开 PhotoSwipe 查看器，支持滚轮/双指缩放、拖拽平移、双击放大、Esc 关闭。
- 排序下拉框：时间新→旧（默认）、时间旧→新、名称 A→Z / Z→A；切换排序保持当前照片不变。
- 「重命名」：扩展名保持不变，同目录重名会被拒绝。
- 「删除」：二次确认后移入系统废纸篓，可恢复；索引与浏览位置自动衔接。
- 「定位文件」：macOS 本机目录时在访达中显示该文件。
- 信息栏显示：序号/总数、完整路径、修改时间、文件大小。
- 时间排序使用文件修改时间（不解析 EXIF，保证 10 万级目录秒级建索引）。

## 安全说明

- 所有文件读写都被限制在已配置的照片根目录内，服务端对路径穿越（`..`、绝对路径、越界目录序号）一律拒绝，并有对应测试覆盖。
- 设置 `RP_PASSWORD` 后启用登录：密码比较与签名校验均为常数时间实现，会话使用 HttpOnly + SameSite=Lax Cookie，HTTPS 反代下自动附加 Secure，有效期 30 天。
- 删除为移入系统废纸篓（Linux 为 XDG 回收站），不做物理删除，可恢复。
- 不设置密码时所有接口无鉴权，仅建议本机使用；局域网/公网部署务必设置 `RP_PASSWORD` 并搭配 HTTPS。

## 项目结构

```
server/   后端：Express 接口、SQLite 索引、缩略图、鉴权、目录监听、路径安全
web/      前端源码：原生 JS + PhotoSwipe，Vite 构建
test/     接口/鉴权/多目录测试、演示照片生成、无头浏览器 UI 自检
data/     运行数据（配置/索引/缩略图缓存，不入库）
dist/     前端构建产物（不入库）
```

## 测试

```bash
npm test        # 后端接口 + 鉴权（临时目录生成测试照片，删除走废纸篓）
npm start       # 另开终端启动服务后：
node test/ui.mjs  # 无头浏览器端到端自检（需本机有 Chrome 或 Playwright 缓存）
```

## 已知限制

- 仅处理常见格式：JPG/PNG/WebP/GIF/BMP/TIFF/AVIF；HEIC/RAW 未支持。
- 缩略图缓存不会自动清理旧文件（文件变更后旧缓存键失效但残留），可定期清空 `data/thumbs/`。
- 「定位文件」仅支持照片目录位于 macOS 本机的情况。

## License

MIT
