import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Closes a TOCTOU race in `IntegrationsService.assertAudienceAssignable`: a
 * check-then-act `findOne` alone can't stop two concurrent create/update
 * calls from both passing validation before either `save()` commits, letting
 * two client apps share an audience and defeating per-app token blinding.
 * Partial so it only constrains rows that actually have an audience set —
 * every existing row is NULL, so this applies cleanly with no backfill.
 */
export class AddClientAppAudienceUniqueIndex1788500000000
  implements MigrationInterface
{
  name = 'AddClientAppAudienceUniqueIndex1788500000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE UNIQUE INDEX "UQ_client_apps_audience"
      ON "client_apps" ("audience")
      WHERE "audience" IS NOT NULL
    `);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX "UQ_client_apps_audience"`);
  }
}
