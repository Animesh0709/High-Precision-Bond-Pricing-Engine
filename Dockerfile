FROM node:20-alpine

WORKDIR /app

# Strict pinned dependency install
COPY package.json package-lock.json ./
RUN npm ci

# Copy TypeScript configs, source, data, UI, and test suites
COPY tsconfig.json tsconfig.test.json ./
COPY src ./src
COPY data ./data
COPY public ./public
COPY tests ./tests

# Compile TypeScript and verify the full test suite during image build
RUN npm run typecheck && npm run build && npm test

# Optional REST API / Web UI port (node dist/server/app.js)
EXPOSE 3000

# Default CLI benchmark & invariant report
CMD ["node", "dist/cli.js"]
