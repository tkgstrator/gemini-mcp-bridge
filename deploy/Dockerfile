FROM oven/bun:1.4.5@sha256:3aa040e5445efa09d75bb428a64ba50db13e2b3ac9b6b0c7f145615f62b2ee18
WORKDIR /app
COPY lib/ lib/
COPY deploy/service.mjs deploy/service.mjs
USER bun
ENTRYPOINT ["bun","deploy/service.mjs"]
