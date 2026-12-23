#!/bin/sh
# Backup de la base del auth-api: pg_dump -> gzip -> Cloudflare R2 (S3-compatible).
# Pensado para correr como cron de Render (runtime Docker). El filesystem del
# cron es efímero: el dump SOLO persiste porque se sube a R2.
#
# Variables requeridas (ver render.yaml / README):
#   DATABASE_URL  connection string de la base (fromDatabase auth-db)
#   R2_ENDPOINT   https://<ACCOUNT_ID>.r2.cloudflarestorage.com
#   R2_BUCKET     nombre del bucket R2
#   AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY  token S3 de R2
# Opcional:
#   BACKUP_PREFIX prefijo de la key (default: auth)
set -eu

: "${DATABASE_URL:?DATABASE_URL requerida}"
: "${R2_ENDPOINT:?R2_ENDPOINT requerida}"
: "${R2_BUCKET:?R2_BUCKET requerida}"

ts=$(date -u +%Y%m%dT%H%M%SZ)
prefix="${BACKUP_PREFIX:-auth}"
raw="/tmp/${prefix}-${ts}.sql"
gz="${raw}.gz"
key="${prefix}/${prefix}-${ts}.sql.gz"

echo "[backup] pg_dump -> ${raw}"
# -f (no pipe) para que 'set -e' corte si pg_dump falla, en vez de subir un
# dump truncado (busybox sh no tiene pipefail).
pg_dump "$DATABASE_URL" --no-owner --no-privileges --clean --if-exists -f "$raw"

gzip -9 "$raw" # produce $gz y borra $raw

size=$(wc -c < "$gz")
echo "[backup] comprimido: ${size} bytes"
# Guard: un dump sano de esta base pesa muchos KB. Si es diminuto, algo falló
# (conexión/credenciales) y subir basura es peor que no subir nada.
[ "$size" -ge 1000 ] || {
  echo "[backup] ERROR: dump demasiado chico (${size} B), abortando" >&2
  exit 1
}

echo "[backup] subiendo -> s3://${R2_BUCKET}/${key}"
aws s3 cp "$gz" "s3://${R2_BUCKET}/${key}" \
  --endpoint-url "$R2_ENDPOINT" \
  --only-show-errors

rm -f "$gz"
echo "[backup] OK -> ${key}"
