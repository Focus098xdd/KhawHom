FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production KHAWHOM_DATA=/data
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY config ./config
COPY skills ./skills
COPY src ./src
USER node
EXPOSE 8787
# The image has no curl, and starting Node twice a minute costs more than the idle server.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD ["bash", "-c", "exec 3<>/dev/tcp/127.0.0.1/8787 && printf 'GET /health HTTP/1.0\\r\\n\\r\\n' >&3 && grep -q ' 200 ' <&3"]
CMD ["node", "src/main.js"]
