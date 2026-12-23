# Imagen del cron de backup: pg_dump (cliente Postgres) + aws-cli (subida a R2).
# Base alpine con pg_dump; aws-cli vive en el repo community de alpine.
# pg_dump debe ser >= versión del server; la Postgres de Render es 18.
FROM postgres:18-alpine

RUN apk add --no-cache aws-cli

# aws-cli v2 calcula checksums nuevos por defecto que R2 no siempre acepta;
# 'when_required' restaura el comportamiento previo (ignorado por aws-cli v1).
# region 'auto' es la que usa R2.
ENV AWS_REQUEST_CHECKSUM_CALCULATION=when_required \
    AWS_RESPONSE_CHECKSUM_VALIDATION=when_required \
    AWS_DEFAULT_REGION=auto

COPY backup.sh /usr/local/bin/backup.sh
RUN chmod +x /usr/local/bin/backup.sh

# Sobrescribe el entrypoint de la imagen postgres (que levantaría el server):
# acá solo queremos correr el script una vez y salir.
ENTRYPOINT ["/usr/local/bin/backup.sh"]
