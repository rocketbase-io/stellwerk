FROM alpine:3.23
RUN apk add --no-cache nodejs
WORKDIR /app
COPY package.json server.ts ./
RUN adduser -D -u 1000 stellwerk && mkdir /data && chown stellwerk /data
USER stellwerk
ENV DATA_DIR=/data PORT=8787
VOLUME /data
EXPOSE 8787
HEALTHCHECK CMD wget -qO- http://127.0.0.1:8787/health || exit 1
CMD ["node", "server.ts"]
