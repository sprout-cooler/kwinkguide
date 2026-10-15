# KwinkGuide 服务端镜像（Docker 形态）
# 多阶段构建：NAS 安装时在容器内编译 Go（无需本机工具链）
# 构建上下文 = app/（compose 的 context: ..）
FROM golang:1.23-alpine AS build
WORKDIR /src
ENV CGO_ENABLED=0 GOPROXY=https://goproxy.cn,direct GOSUMDB=off
COPY server/go.mod server/go.sum ./
RUN go mod download
COPY server/ ./
RUN go build -trimpath -ldflags="-s -w" -o /out/kwinkguide-server .

FROM alpine:3.20
COPY --from=build /out/kwinkguide-server /app/kwinkguide-server
COPY www /app/www
# SOCKET_PATH / DATA_DIR / GATEWAY_PREFIX / DOCKER_SOCK 由 compose 注入
ENTRYPOINT ["/app/kwinkguide-server"]
