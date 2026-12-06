import { MigrationInterface, QueryRunner } from 'typeorm';

export class AdoptPostDeletions1796553841965 implements MigrationInterface {
  name = 'AdoptPostDeletions1796553841965';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DELETE FROM "manifest_stamps" WHERE "manifest_id" IN (SELECT "id" FROM "manifests" WHERE "type" IN ('flags', 'appeals'))`,
    );
    await queryRunner.query(
      `DELETE FROM "contiguity_gaps" WHERE "type" IN ('flags', 'appeals')`,
    );
    await queryRunner.query(
      `DELETE FROM "manifests" WHERE "type" IN ('flags', 'appeals')`,
    );
    await queryRunner.query(`DELETE FROM "flags"`);
    await queryRunner.query(`DELETE FROM "appeals"`);
    await queryRunner.query(
      `DELETE FROM "labels" WHERE "id" LIKE '/flags/%' OR "id" LIKE '/appeals/%'`,
    );
    await queryRunner.query(`ALTER TABLE "flags" DROP COLUMN "type"`);
    await queryRunner.query(`DROP TYPE "public"."flags_type_enum"`);
    await queryRunner.query(
      `ALTER TYPE "public"."appeals_qtype_enum" RENAME TO "appeals_qtype_enum_old"`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."appeals_qtype_enum" AS ENUM('post_deletion')`,
    );
    await queryRunner.query(
      `ALTER TABLE "appeals" ALTER COLUMN "qtype" TYPE "public"."appeals_qtype_enum" USING "qtype"::"text"::"public"."appeals_qtype_enum"`,
    );
    await queryRunner.query(`DROP TYPE "public"."appeals_qtype_enum_old"`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DELETE FROM "manifest_stamps" WHERE "manifest_id" IN (SELECT "id" FROM "manifests" WHERE "type" IN ('flags', 'appeals'))`,
    );
    await queryRunner.query(
      `DELETE FROM "contiguity_gaps" WHERE "type" IN ('flags', 'appeals')`,
    );
    await queryRunner.query(
      `DELETE FROM "manifests" WHERE "type" IN ('flags', 'appeals')`,
    );
    await queryRunner.query(`DELETE FROM "flags"`);
    await queryRunner.query(`DELETE FROM "appeals"`);
    await queryRunner.query(
      `DELETE FROM "labels" WHERE "id" LIKE '/flags/%' OR "id" LIKE '/appeals/%'`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."appeals_qtype_enum_old" AS ENUM('flag')`,
    );
    await queryRunner.query(
      `ALTER TABLE "appeals" ALTER COLUMN "qtype" TYPE "public"."appeals_qtype_enum_old" USING "qtype"::"text"::"public"."appeals_qtype_enum_old"`,
    );
    await queryRunner.query(`DROP TYPE "public"."appeals_qtype_enum"`);
    await queryRunner.query(
      `ALTER TYPE "public"."appeals_qtype_enum_old" RENAME TO "appeals_qtype_enum"`,
    );
    await queryRunner.query(
      `CREATE TYPE "public"."flags_type_enum" AS ENUM('flag', 'deletion')`,
    );
    await queryRunner.query(
      `ALTER TABLE "flags" ADD "type" "public"."flags_type_enum" NOT NULL`,
    );
  }
}
