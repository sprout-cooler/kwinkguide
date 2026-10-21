# KwinkGuide 服务端镜像（Docker 形态）
# 多阶段构建：NAS 安装时在容器内编译 Go（无需本机工具链）
# 构建上下文 = app/（compose 的 context: ..）
#
# ⚠️ 多架构关键：用 buildx 注入的 TARGETARCH 做**交叉编译**，
#    而不是在目标架构容器里跑编译器。
#    原因：arm64 的 golang 镜像在 x86 宿主上要靠 QEMU 模拟（极慢，实测 >20 分钟），
#    而交叉编译只需一次 amd64 编译器（server 用的是纯 Go sqlite，CGO_ENABLED=0 即可）。
FROM --platform=$BUILDPLATFORM golang:1.23-alpine AS build
WORKDIR /src
ENV CGO_ENABLED=0 GOPROXY=https://goproxy.cn,direct GOSUMDB=off
COPY server/go.mod server/go.sum ./
RUN go mod download
COPY server/ ./
# ⚠️ TARGETOS/TARGETARCH 是 buildx 的**自动平台 ARG**，在 stage 内必须
#    **不带默认值**地重新声明才会被注入（Docker 文档：redefine it without a value）。
#    写成 `ARG TARGETARCH=amd64` 会让默认值反过来覆盖注入值 →
#    arm64 镜像里塞进 x86-64 二进制（实测 e_machine=0x3e 而非 0xb7，arm64 上直接崩）。
ARG TARGETOS
ARG TARGETARCH
RUN GOOS=${TARGETOS:-linux} GOARCH=${TARGETARCH:-amd64} \
    go build -trimpath -ldflags="-s -w" -o /out/kwinkguide-server . \
 && echo "built for ${TARGETOS:-linux}/${TARGETARCH:-amd64}"

FROM alpine:3.20
# OCI 元信息：Docker Hub 页面会显示这些 label
ARG VERSION=dev
ARG BUILD_DATE=unknown
LABEL org.opencontainers.image.title="KwinkGuide" \
      org.opencontainers.image.description="个人导航页 + Docker 容器自动识别 + 多端数据同步（NAS 权威副本）" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.created="${BUILD_DATE}" \
      org.opencontainers.image.source="https://gitee.com/cool_fashion_palace_2514978304/kwink-guide" \
      org.opencontainers.image.licenses="MIT"
COPY --from=build /out/kwinkguide-server /app/kwinkguide-server
# ⚠️ server/version.txt 通过上面的 COPY server/ ./ 进来，被 //go:embed 编进二进制，
#    /api/health 返回的就是它（版本单一事实来源 = app/server/version.txt）。
COPY www /app/www
# SOCKET_PATH / DATA_DIR / GATEWAY_PREFIX / DOCKER_SOCK / DEVICE_PORT 由 compose 注入
ENTRYPOINT ["/app/kwinkguide-server"]