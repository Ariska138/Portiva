FROM postgres:16-alpine
RUN apk add --no-cache nodejs npm
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts && mkdir -p /app/data && chown postgres:postgres /app/data
COPY LICENSE core.js scheduler.js server.js ./
COPY public ./public
USER postgres
ENTRYPOINT ["node"]
CMD ["server.js"]
