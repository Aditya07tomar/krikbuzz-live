FROM node:24-bookworm-slim
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev
COPY *.mjs ./
COPY public ./public
ENV HOST=0.0.0.0 PORT=3000 DB_PATH=/data/krikbuzz.sqlite
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 3000
CMD ["node", "server.mjs"]
