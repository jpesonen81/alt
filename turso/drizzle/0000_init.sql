CREATE TABLE `attachments` (
	`id` text PRIMARY KEY NOT NULL,
	`clerk_user_id` text NOT NULL,
	`entry_id` text NOT NULL,
	`blob_key` text NOT NULL,
	`file_name` text NOT NULL,
	`media_type` text NOT NULL,
	`byte_size` integer NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`entry_id`) REFERENCES `entries`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_attachments_entry` ON `attachments` (`entry_id`);--> statement-breakpoint
CREATE INDEX `idx_attachments_user` ON `attachments` (`clerk_user_id`);--> statement-breakpoint
CREATE TABLE `entries` (
	`id` text PRIMARY KEY NOT NULL,
	`clerk_user_id` text NOT NULL,
	`title` text NOT NULL,
	`body` text NOT NULL,
	`mood` text,
	`visibility` text DEFAULT 'private' NOT NULL,
	`published_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_entries_user_created_at` ON `entries` (`clerk_user_id`,"created_at" desc);--> statement-breakpoint
CREATE INDEX `idx_entries_visibility_published_at` ON `entries` (`visibility`,"published_at" desc);