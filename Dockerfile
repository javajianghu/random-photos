# 基础镜像可通过 --build-arg NODE_IMAGE=... 覆盖（如改用镜像加速源）
ARG NODE_IMAGE=node:22-alpine

# ---- 构建阶段：安装全部依赖并构建前端产物 ----
FROM ${NODE_IMAGE} AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY vite.config.js ./
COPY web ./web
RUN npm run build

# ---- 运行阶段：仅生产依赖 + 服务端代码 + 前端产物 ----
FROM ${NODE_IMAGE}
ENV NODE_ENV=production \
    PORT=8321 \
    RP_DATA_DIR=/data
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY server ./server
COPY --from=build /app/dist ./dist
RUN mkdir -p /data && chown -R node:node /data /app
USER node
EXPOSE 8321
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8321/api/auth-state >/dev/null || exit 1
CMD ["node", "server/index.js"]