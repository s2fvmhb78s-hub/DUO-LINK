FROM node:22-alpine
WORKDIR /app
COPY package.json ./
COPY server ./server
COPY web ./web
COPY src/core ./src/core
ENV PORT=3000
ENV ALLOW_ATTACK_DEMO=0
EXPOSE 3000
CMD ["node", "server/relay.js"]
