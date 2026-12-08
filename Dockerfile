# 运行时零第三方依赖的静态/模拟服务，仅需 Node 基础镜像。
# 构建期压缩产物 public/app.min.js 已随仓库提交（由 scripts/build.mjs + devDependency esbuild
# 在本地生成），因此镜像内无需 npm install、无需联网；高级引擎 exporter.mjs 由浏览器按需懒加载。
FROM node:22-alpine

WORKDIR /app

# 先拷清单以利用层缓存；本项目无第三方依赖
COPY package.json ./
COPY server.js ./
COPY public ./public

ENV NODE_ENV=production \
    PORT=8080 \
    HOST=0.0.0.0

EXPOSE 8080

HEALTHCHECK --interval=10s --timeout=3s --start-period=3s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.js"]
