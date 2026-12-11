# Backup verification

The scheduler checks backup objects daily. Configure `AHD_BACKUP_R2_ENDPOINT`, `AHD_BACKUP_R2_BUCKET`, `AHD_BACKUP_R2_PREFIX`, `AHD_BACKUP_R2_ACCESS_KEY_ID`, and `AHD_BACKUP_R2_SECRET_ACCESS_KEY` on the cron owner. Use separate credentials limited to listing the backup bucket, not upload or deletion credentials. The backup bucket can differ from the media bucket. A missing configuration, failed listing, backup older than 30 hours, or a size decrease greater than 20% from the latest backup on the previous UTC day triggers an operations alert. Configure the operations alert webhook and monitor delivery independently.

A successful object listing is not a restore test. Run a full restore to an isolated temporary MongoDB instance weekly, never against the live database. For example, after starting a disposable MongoDB instance and setting `ISOLATED_MONGO_URI` to its URI and `ARCHIVE` to a verified backup:

```sh
mongorestore --uri="$ISOLATED_MONGO_URI" --archive="$ARCHIVE" --gzip --oplogReplay
mongosh "$ISOLATED_MONGO_URI" --eval 'db.getSiblingDB("a-house-divided").getCollectionNames().sort().forEach(n => print(n, db.getSiblingDB("a-house-divided").getCollection(n).countDocuments({})))'
```

Compare restored collection counts to the backup's count manifest, check the restore summary for failed documents, then destroy the isolated instance. Do not copy production data into a shared development database.
