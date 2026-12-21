FROM nginx:1.28-alpine
COPY mobile.conf /etc/nginx/conf.d/default.conf
