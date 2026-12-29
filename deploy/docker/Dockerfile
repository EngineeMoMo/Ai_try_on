# 衣序服务镜像：先构建网页应用，再装后端依赖，最后组成一个很小的运行镜像。
# 构建（项目根目录）：docker compose -f deploy/docker/compose.yml build

# 访问不了 Docker Hub 时，可以换成其他官方来源的等价基础镜像，例如：
#   --build-arg PYTHON_IMAGE=ghcr.io/astral-sh/uv:python3.12-bookworm-slim
# 没有 Node 镜像可用时，先在本机运行 npm run build，再加：--build-arg WEB_STAGE=web-prebuilt
ARG PYTHON_IMAGE=python:3.12-slim
ARG NODE_IMAGE=node:22-slim
ARG WEB_STAGE=web-built

# ---- 1. 网页应用 -------------------------------------------------------------
FROM ${NODE_IMAGE} AS web
WORKDIR /build
COPY package.json package-lock.json ./
COPY apps/mobile/package.json apps/mobile/package.json
RUN npm ci --no-audit --no-fund
COPY apps/mobile apps/mobile
RUN npm run build

FROM scratch AS web-built
COPY --from=web /build/apps/mobile/dist/build/h5 /

FROM scratch AS web-prebuilt
COPY apps/mobile/dist/build/h5 /

FROM ${WEB_STAGE} AS webdist

# ---- 2. 后端依赖（逐个文件校验哈希：被替换或被篡改的包会让构建失败）--------------
# requirements.docker.txt 由 tools/lock-hashes.py 生成；改了依赖版本后需要重新生成。
FROM ${PYTHON_IMAGE} AS deps
ENV PIP_DISABLE_PIP_VERSION_CHECK=1 PIP_NO_CACHE_DIR=1
COPY services/api/requirements.docker.txt /tmp/requirements.docker.txt
RUN python -m venv /opt/venv  && /opt/venv/bin/pip install --require-hashes --only-binary=:all: -r /tmp/requirements.docker.txt

# ---- 3. 运行镜像 -------------------------------------------------------------
FROM ${PYTHON_IMAGE} AS runtime
ARG UID=10001
LABEL org.opencontainers.image.title="yixu" \
      org.opencontainers.image.description="Private wardrobe try-on task service and web app"
ENV PATH=/opt/venv/bin:$PATH \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    YIXU_HOST=0.0.0.0 \
    YIXU_PORT=8000 \
    YIXU_DATA_DIR=/data \
    YIXU_WEB_ROOT=/srv/yixu/web
RUN useradd --uid ${UID} --no-create-home --shell /usr/sbin/nologin yixu \
 && mkdir -p /data /srv/yixu && chown ${UID}:${UID} /data
COPY --from=deps /opt/venv /opt/venv
COPY --chown=root:root services/api/app /srv/yixu/app
COPY --from=webdist --chown=root:root / /srv/yixu/web
# 启动用的 compose 文件也放进镜像。服务器只拉镜像、不拿源代码时从这里取出来，见 docs/deploy-server.md。里面没有口令和密钥。
COPY --chown=root:root deploy/docker/compose.yml deploy/docker/compose.*.yml deploy/docker/Caddyfile.compose /srv/yixu/deploy/
WORKDIR /srv/yixu
USER ${UID}
VOLUME ["/data"]
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["python", "-c", "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8000/api/health', timeout=4).status == 200 else 1)"]
# API + 网页应用。任务进程使用同一镜像：command: python -m app.worker
CMD ["python", "-m", "app.server"]
