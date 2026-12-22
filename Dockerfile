# The tag must match the playwright version in package.json.
FROM mcr.microsoft.com/playwright:v1.66.0-noble

ARG DEBIAN_FRONTEND=noninteractive

COPY docker-font.conf /etc/fonts/local.conf
ENV FREETYPE_PROPERTIES="truetype:interpreter-version=35"
RUN apt-get update \
	&& apt-get install -y --no-install-recommends \
		dumb-init \
		fontconfig \
		fonts-freefont-ttf \
		fonts-gfs-neohellenic \
		fonts-indic \
		fonts-ipafont-gothic \
		fonts-kacst \
		fonts-liberation \
		fonts-noto-cjk \
		fonts-noto-color-emoji \
		fonts-roboto \
		fonts-thai-tlwg \
		fonts-ubuntu \
		fonts-wqy-zenhei \
	&& rm -rf /var/lib/apt/lists/*

WORKDIR /home/pwuser/pagedjs-cli

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# Includes dist/browser.js, built before the image.
COPY . ./
RUN ln -s "$PWD/src/cli.js" /usr/local/bin/pagedjs-cli

USER pwuser
WORKDIR /work

ENTRYPOINT ["dumb-init", "--"]
CMD ["pagedjs-cli", "--help"]
