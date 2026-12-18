import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddAppMemberships1788300000000 implements MigrationInterface {
  name = 'AddAppMemberships1788300000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "app_memberships" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "client_app_id" uuid NOT NULL,
        "user_id" uuid NOT NULL,
        "is_active" boolean NOT NULL DEFAULT true,
        "granted_by_user_id" uuid,
        "created_at" TIMESTAMP NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "PK_app_memberships" PRIMARY KEY ("id"),
        CONSTRAINT "uq_app_membership_app_user" UNIQUE ("client_app_id", "user_id"),
        CONSTRAINT "FK_app_memberships_client_app" FOREIGN KEY ("client_app_id")
          REFERENCES "client_apps"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_app_memberships_user" FOREIGN KEY ("user_id")
          REFERENCES "users"("id") ON DELETE CASCADE
      )
    `);
    await q.query(
      `CREATE INDEX "IDX_app_memberships_client_app" ON "app_memberships" ("client_app_id")`,
    );
    await q.query(
      `CREATE INDEX "IDX_app_memberships_user" ON "app_memberships" ("user_id")`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX "IDX_app_memberships_user"`);
    await q.query(`DROP INDEX "IDX_app_memberships_client_app"`);
    await q.query(`DROP TABLE "app_memberships"`);
  }
}
