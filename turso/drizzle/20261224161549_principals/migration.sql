CREATE TABLE `principals` (
	`id` text PRIMARY KEY,
	`kind` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
INSERT INTO `principals` (`id`, `kind`, `created_at`)
SELECT `clerk_user_id`, 'clerk', MIN(`created_at`)
FROM (
	SELECT `clerk_user_id`, `created_at` FROM `entries`
	UNION ALL
	SELECT `clerk_user_id`, `created_at` FROM `attachments`
)
GROUP BY `clerk_user_id`;
--> statement-breakpoint
CREATE TABLE `identities` (
	`id` text PRIMARY KEY,
	`principal_id` text NOT NULL,
	`provider` text NOT NULL,
	`subject` text NOT NULL,
	`created_at` text NOT NULL,
	CONSTRAINT `fk_identities_principal_id_principals_id_fk` FOREIGN KEY (`principal_id`) REFERENCES `principals`(`id`)
);
--> statement-breakpoint
INSERT INTO `identities` (`id`, `principal_id`, `provider`, `subject`, `created_at`)
SELECT 'clerk:' || `id`, `id`, 'clerk', `id`, `created_at`
FROM `principals`
WHERE `kind` = 'clerk';
--> statement-breakpoint
CREATE TABLE `sessions` (
	`id` text PRIMARY KEY,
	`principal_id` text NOT NULL,
	`token_hash` text NOT NULL,
	`expires_at` text NOT NULL,
	`revoked_at` text,
	`created_at` text NOT NULL,
	CONSTRAINT `fk_sessions_principal_id_principals_id_fk` FOREIGN KEY (`principal_id`) REFERENCES `principals`(`id`)
);
--> statement-breakpoint
ALTER TABLE `attachments` RENAME COLUMN `clerk_user_id` TO `owner_principal_id`;--> statement-breakpoint
ALTER TABLE `entries` RENAME COLUMN `clerk_user_id` TO `owner_principal_id`;--> statement-breakpoint
DROP INDEX `idx_attachments_user`;--> statement-breakpoint
DROP INDEX `idx_entries_user_created_at`;--> statement-breakpoint
CREATE INDEX `idx_attachments_owner` ON `attachments` (`owner_principal_id`);--> statement-breakpoint
CREATE INDEX `idx_entries_owner_created_at` ON `entries` (`owner_principal_id`,"created_at" desc);--> statement-breakpoint
CREATE UNIQUE INDEX `idx_identities_provider_subject` ON `identities` (`provider`,`subject`);--> statement-breakpoint
CREATE INDEX `idx_identities_principal` ON `identities` (`principal_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `idx_sessions_token_hash` ON `sessions` (`token_hash`);--> statement-breakpoint
CREATE INDEX `idx_sessions_principal` ON `sessions` (`principal_id`);
