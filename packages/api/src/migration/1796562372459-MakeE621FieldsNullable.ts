import { MigrationInterface, QueryRunner } from 'typeorm';

export class MakeE621FieldsNullable1796562372459 implements MigrationInterface {
  name = 'MakeE621FieldsNullable1796562372459';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "tickets" ALTER COLUMN "reason" DROP NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "tag_implications" ALTER COLUMN "updated_at" DROP NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "tag_aliases" ALTER COLUMN "updated_at" DROP NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "post_versions" ALTER COLUMN "rating" DROP NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "post_versions" ALTER COLUMN "description" DROP NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "post_versions" ALTER COLUMN "source" DROP NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "post_replacements" ALTER COLUMN "source" DROP NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "post_replacements" ALTER COLUMN "file_name" DROP NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "posts" ALTER COLUMN "updated_at" DROP NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "mod_actions" ALTER COLUMN "creator_id" DROP NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "mod_actions" ALTER COLUMN "action" DROP NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "flags" ALTER COLUMN "reason" DROP NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "flags" ALTER COLUMN "updated_at" DROP NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "feedbacks" ALTER COLUMN "updater_id" DROP NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "bulk_update_requests" ALTER COLUMN "title" DROP NOT NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "bulk_update_requests" ALTER COLUMN "title" SET NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "feedbacks" ALTER COLUMN "updater_id" SET NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "flags" ALTER COLUMN "updated_at" SET NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "flags" ALTER COLUMN "reason" SET NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "mod_actions" ALTER COLUMN "action" SET NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "mod_actions" ALTER COLUMN "creator_id" SET NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "posts" ALTER COLUMN "updated_at" SET NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "post_replacements" ALTER COLUMN "file_name" SET NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "post_replacements" ALTER COLUMN "source" SET NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "post_versions" ALTER COLUMN "source" SET NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "post_versions" ALTER COLUMN "description" SET NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "post_versions" ALTER COLUMN "rating" SET NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "tag_aliases" ALTER COLUMN "updated_at" SET NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "tag_implications" ALTER COLUMN "updated_at" SET NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "tickets" ALTER COLUMN "reason" SET NOT NULL`,
    );
  }
}
