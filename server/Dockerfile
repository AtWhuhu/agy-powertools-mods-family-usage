FROM node:22-alpine

WORKDIR /app

COPY package.json ./
COPY lib ./lib
COPY server ./server

ENV NODE_ENV=production
ENV PORT=8787
ENV HOST=0.0.0.0
ENV DATA_DIR=/data

VOLUME ["/data"]
EXPOSE 8787

CMD ["node", "server/main.mjs"]
