FROM node:24
WORKDIR /app
RUN npm install -g pnpm@12.16.1
COPY --chown=node:node . .
# A new model cache volume takes the owner of this directory
RUN mkdir /models && chown node:node /app /models
USER node
RUN pnpm install --frozen-lockfile --filter 'auth...' --filter 'order...' --filter 'product...' --filter 'web...' --filter '@projectx/search...' --filter '@projectx/embeddings-app...' --filter projectx
RUN DATABASE_URL=postgresql://localhost:5432/build pnpm turbo run build --filter=auth --filter=order --filter=product --filter=web --filter=@projectx/search --filter=@projectx/embeddings-app --concurrency=2
