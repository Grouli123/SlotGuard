FROM node:24-bookworm-slim AS base
WORKDIR /app
RUN apt-get update -y && apt-get install -y openssl && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json* ./
RUN npm ci --ignore-scripts

COPY prisma ./prisma
RUN npx --no-install prisma generate

COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# Не root: при уязвимости в приложении злоумышленник не получит права администратора контейнера.
RUN chown -R node:node /app
USER node

ENV NODE_ENV=production
EXPOSE 3000
CMD ["sh", "-c", "npx --no-install prisma migrate deploy && node dist/index.js"]
