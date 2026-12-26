FROM node:24-bookworm-slim AS frontend
WORKDIR /app/client
COPY client/package*.json ./
RUN npm ci --no-fund --no-audit
COPY client .
RUN npm run build

FROM node:24-bookworm-slim AS deps
WORKDIR /app/server
COPY server/package*.json server/render-build.js ./
RUN npm ci --omit=dev --no-audit --no-fund

FROM deps AS worker
ADD --checksum=sha256:2d976c54dfad5ddcbd2c8c35d08d0f9ece72e3700b21db21c9cd907a9578d8cd https://fastdl.mongodb.org/tools/db/mongodb-database-tools-debian12-x86_64-100.12.2.tgz /tools.tgz
RUN tar -xzf /tools.tgz -C /usr/local/bin --strip-components=2 --wildcards '*/bin/mongodump' && rm /tools.tgz
RUN apt-get update && apt-get install -y --no-install-recommends libgssapi-krb5-2 ca-certificates && rm -rf /var/lib/apt/lists/* && mongodump --version
COPY server/backup.js ./
RUN chmod a+r package.json backup.js
USER node
RUN node -e "require('./backup')" && mongodump --version
CMD ["node","backup.js"]

# Assemble only the runtime files in one layer. Test fixtures and the demo entry point stay out.
FROM deps AS web
RUN --mount=type=bind,source=server,target=/src \
    --mount=type=bind,from=frontend,source=/app/client/dist,target=/ui \
    mkdir -p /app/client/dist && cp -R /ui/. /app/client/dist/ && \
    cp -R /src/models /src/middleware /src/services /src/socket /src/routes . && \
    cp /src/app.js /src/index.js /src/tracing.js . && \
    chmod -R a+rX package.json *.js models middleware services socket routes /app/client/dist
ENV NODE_ENV=production PORT=5000
USER node
RUN test ! -e demo.js && test ! -e demoAccess.js && test ! -e seed.js && node -e "require('./app'); require('node:fs').readFileSync('../client/dist/index.html'); require('argon2').hash('build-check').then(() => console.log('Web runtime ready'))"
EXPOSE 5000
CMD ["node","index.js"]
