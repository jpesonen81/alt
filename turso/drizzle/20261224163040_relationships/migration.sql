CREATE TABLE `relationships` (
	`id` text PRIMARY KEY,
	`from_principal_id` text NOT NULL,
	`to_principal_id` text NOT NULL,
	`kind` text NOT NULL,
	`created_at` text NOT NULL,
	CONSTRAINT `fk_relationships_from_principal_id_principals_id_fk` FOREIGN KEY (`from_principal_id`) REFERENCES `principals`(`id`),
	CONSTRAINT `fk_relationships_to_principal_id_principals_id_fk` FOREIGN KEY (`to_principal_id`) REFERENCES `principals`(`id`)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_relationships_from_to_kind` ON `relationships` (`from_principal_id`,`to_principal_id`,`kind`);--> statement-breakpoint
CREATE INDEX `idx_relationships_to_kind` ON `relationships` (`to_principal_id`,`kind`);