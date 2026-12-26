FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json ./
COPY client/package*.json ./client/
COPY server/package*.json ./server/

RUN npm --prefix client ci && npm --prefix server ci

COPY client ./client
COPY server ./server

RUN npm run build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production

COPY package.json ./
COPY server/package*.json ./server/
RUN npm --prefix server ci --omit=dev

COPY --from=builder /app/server/dist ./server/dist
COPY --from=builder /app/client/dist ./client/dist

EXPOSE 4000
CMD ["npm", "start"]
