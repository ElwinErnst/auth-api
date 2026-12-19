import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddClientAppAudience1788400000000 implements MigrationInterface {
  name = 'AddClientAppAudience1788400000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(
      `ALTER TABLE "client_apps" ADD COLUMN "audience" character varying(255)`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "client_apps" DROP COLUMN "audience"`);
  }
}
