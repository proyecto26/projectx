FROM node:24
WORKDIR /app
RUN npm install -g pnpm@12.16.1
COPY --chown=node:node . .
RUN chown node:node /app
USER node
RUN pnpm install --frozen-lockfile --filter 'auth...' --filter projectx
RUN DATABASE_URL=postgresql://localhost:5432/build pnpm turbo run build --filter=auth --concurrency=2
CMD ["sh", "-ec", "pnpm --filter @projectx/db prisma:migrate && exec node apps/auth/dist/main.js"]
