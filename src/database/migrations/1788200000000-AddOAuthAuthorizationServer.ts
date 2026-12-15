import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddOAuthAuthorizationServer1788200000000 implements MigrationInterface {
  name = 'AddOAuthAuthorizationServer1788200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "oauth_clients" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "client_id" character varying(64) NOT NULL,
        "client_name" character varying(200),
        "redirect_uris" text array NOT NULL,
        "grant_types" text array NOT NULL,
        "token_endpoint_auth_method" character varying(32) NOT NULL DEFAULT 'none',
        "tenant_id" uuid,
        "audience" character varying(200),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_oauth_clients" PRIMARY KEY ("id"),
        CONSTRAINT "FK_oauth_clients_tenant" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_oauth_clients_client_id" ON "oauth_clients" ("client_id")`,
    );

    await queryRunner.query(`
      CREATE TABLE "oauth_authorization_codes" (
        "code_hash" character varying(64) NOT NULL,
        "client_id" character varying(64) NOT NULL,
        "user_id" uuid NOT NULL,
        "tenant_id" uuid NOT NULL,
        "role" character varying(20) NOT NULL,
        "redirect_uri" text NOT NULL,
        "code_challenge" character varying(128) NOT NULL,
        "code_challenge_method" character varying(10) NOT NULL,
        "scope" text,
        "resource" text,
        "audience" character varying(200) NOT NULL,
        "session_id" uuid,
        "ip" text,
        "user_agent" text,
        "expires_at" TIMESTAMP WITH TIME ZONE NOT NULL,
        "consumed_at" TIMESTAMP WITH TIME ZONE,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_oauth_authorization_codes" PRIMARY KEY ("code_hash"),
        CONSTRAINT "CK_oauth_authorization_codes_method" CHECK ("code_challenge_method" = 'S256'),
        CONSTRAINT "FK_oauth_authorization_codes_client" FOREIGN KEY ("client_id") REFERENCES "oauth_clients"("client_id") ON DELETE CASCADE,
        CONSTRAINT "FK_oauth_authorization_codes_user" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_oauth_authorization_codes_tenant" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "IDX_oauth_authorization_codes_client_id" ON "oauth_authorization_codes" ("client_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_oauth_authorization_codes_expires_at" ON "oauth_authorization_codes" ("expires_at")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX "public"."IDX_oauth_authorization_codes_expires_at"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_oauth_authorization_codes_client_id"`,
    );
    await queryRunner.query(`DROP TABLE "oauth_authorization_codes"`);
    await queryRunner.query(`DROP INDEX "public"."UQ_oauth_clients_client_id"`);
    await queryRunner.query(`DROP TABLE "oauth_clients"`);
  }
}
