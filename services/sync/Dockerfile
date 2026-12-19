FROM node:24-alpine
WORKDIR /app
COPY package.json server.ts ./
RUN mkdir /data && chown node:node /data
USER node
ENV DATA_DIR=/data PORT=8787
VOLUME /data
EXPOSE 8787
HEALTHCHECK CMD wget -qO- http://127.0.0.1:8787/health || exit 1
CMD ["node", "server.ts"]
