# Backup semanal de la base del auth-api → Cloudflare R2

Cron de Render (runtime Docker) que corre `pg_dump` sobre `auth-db`, comprime y
sube el dump a un bucket de Cloudflare R2. **Fuera de Render.**

> ⚠️ **La `auth-db` está en plan `free`** (ver `../../render.yaml`). Una Postgres
> free de Render **no tiene backups ni PITR** y **caduca ~90 días**. Este backup
> externo es, hoy, tu **única** red de seguridad para esta base. Si la base es
> importante, lo correcto además es pasarla a un plan pago.

Piezas:

- `backup.sh` — `pg_dump | gzip | aws s3 cp` a R2, con guard de tamaño.
- `Dockerfile` — `postgres:17-alpine` + `aws-cli`.
- cron `auth-db-backup` en `../../render.yaml`.

La key en el bucket queda: `auth/auth-YYYYMMDDTHHMMSSZ.sql.gz`. Comparte bucket
con el backup del CRM (prefijo `crm/`), separado por prefijo.

## Setup (una sola vez)

Reutiliza el mismo bucket y token R2 del backup del CRM (el token tiene que
tener permiso sobre este bucket). En Render, servicio `auth-db-backup` →
Environment:

- `R2_ENDPOINT` = `https://<ACCOUNT_ID>.r2.cloudflarestorage.com`
- `R2_BUCKET` = el mismo bucket del CRM
- `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` = las mismas credenciales R2
- (`DATABASE_URL` y `BACKUP_PREFIX=auth` los cablea el blueprint.)

Deploy del blueprint y, para probar sin esperar al lunes, *Trigger Run*.

## Restaurar

```sh
aws s3 cp "s3://<BUCKET>/auth/auth-YYYYMMDDTHHMMSSZ.sql.gz" ./restore.sql.gz \
  --endpoint-url "https://<ACCOUNT_ID>.r2.cloudflarestorage.com"
gunzip restore.sql.gz
psql "<DATABASE_URL_destino>" -f restore.sql
```

> Restaurá siempre contra una base de prueba primero, nunca directo sobre prod.
