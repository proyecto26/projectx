FROM amazon/aws-cli:2.40.2
COPY scripts/storage/setup-bucket.sh /setup-bucket.sh
ENTRYPOINT ["/bin/sh", "/setup-bucket.sh"]
