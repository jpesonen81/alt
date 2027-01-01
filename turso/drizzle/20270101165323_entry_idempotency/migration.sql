ALTER TABLE `entries` ADD `idempotency_key_hash` text;--> statement-breakpoint
ALTER TABLE `entries` ADD `idempotency_request_hash` text;--> statement-breakpoint
CREATE UNIQUE INDEX `idx_entries_owner_idempotency_key` ON `entries` (`owner_principal_id`,`idempotency_key_hash`);