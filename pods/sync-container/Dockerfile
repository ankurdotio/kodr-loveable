FROM node:20-alpine

WORKDIR /app

COPY package*.json ./
RUN npm install --omit=dev

COPY src ./src

RUN chmod -R a+rX /app

USER node

# Default command runs the sidecar uploader; override command to ["node", "src/hydrate.js"] for initContainer.
CMD ["node", "src/uploader.js"]
