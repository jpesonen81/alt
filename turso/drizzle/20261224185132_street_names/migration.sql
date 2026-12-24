CREATE TABLE `password_credentials` (
	`principal_id` text PRIMARY KEY,
	`salt` text NOT NULL,
	`hash` text NOT NULL,
	`iterations` integer NOT NULL,
	`created_at` text NOT NULL,
	CONSTRAINT `fk_password_credentials_principal_id_principals_id_fk` FOREIGN KEY (`principal_id`) REFERENCES `principals`(`id`)
);
--> statement-breakpoint
ALTER TABLE `principals` ADD `username` text;--> statement-breakpoint
ALTER TABLE `principals` ADD `expires_at` text;--> statement-breakpoint
CREATE UNIQUE INDEX `idx_principals_username` ON `principals` (`username`);--> statement-breakpoint
CREATE INDEX `idx_principals_expires_at` ON `principals` (`expires_at`);--> statement-breakpoint
UPDATE `principals` SET `kind` = 'linked' WHERE `kind` = 'clerk';--> statement-breakpoint
UPDATE `principals` SET `kind` = 'street' WHERE `kind` = 'guest';