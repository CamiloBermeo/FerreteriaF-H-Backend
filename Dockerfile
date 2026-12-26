FROM node:22-alpine AS compilacion
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY prisma ./prisma
RUN npx prisma generate
COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-alpine AS ejecucion
ENV NODE_ENV=production
WORKDIR /app
COPY --from=compilacion --chown=node:node /app/package.json ./package.json
COPY --from=compilacion --chown=node:node /app/node_modules ./node_modules
COPY --from=compilacion --chown=node:node /app/prisma ./prisma
COPY --from=compilacion --chown=node:node /app/dist ./dist
ENV RUTA_COMPROBANTES=/app/comprobantes
RUN mkdir -p /app/comprobantes && chown node:node /app/comprobantes
VOLUME ["/app/comprobantes"]
USER node
EXPOSE 3000
CMD ["node", "dist/server.js"]
