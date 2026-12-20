FROM mcr.microsoft.com/playwright:v1.50.0-noble
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev
COPY server.js ./
ENV PORT=8787
EXPOSE 8787
CMD ["node", "server.js"]
