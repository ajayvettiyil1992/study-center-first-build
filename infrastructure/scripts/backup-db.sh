#!/bin/sh
# Logical PostgreSQL backup (custom format). Run from the repository root on the host.
# Example cron:  15 2 * * * cd /opt/study-center && ./infrastructure/scripts/backup-db.sh
# Restore:       docker compose exec -T db pg_restore -U study_center -d study_center --clean < db-XXXX.dump
set -eu
STAMP=$(date +%Y%m%d-%H%M%S)
DEST=${BACKUP_DIR:-/var/backups/study-center}
mkdir -p "$DEST"
docker compose exec -T db pg_dump -U "${POSTGRES_USER:-study_center}" -Fc "${POSTGRES_DB:-study_center}" > "$DEST/db-$STAMP.dump"
find "$DEST" -name 'db-*.dump' -mtime +"${RETENTION_DAYS:-14}" -delete
echo "Backup written: $DEST/db-$STAMP.dump"
