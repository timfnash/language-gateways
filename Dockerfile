FROM nginx:alpine
COPY site/ /usr/share/nginx/html/
COPY 40-staging-config.sh /docker-entrypoint.d/40-staging-config.sh
EXPOSE 80
