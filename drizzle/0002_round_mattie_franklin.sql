RENAME TABLE `whatsapp_alerts` TO `telegram_alerts`;--> statement-breakpoint
ALTER TABLE `outreach_emails` RENAME COLUMN `sendgridMessageId` TO `emailMessageId`;--> statement-breakpoint
ALTER TABLE `telegram_alerts` DROP PRIMARY KEY;--> statement-breakpoint
ALTER TABLE `telegram_alerts` ADD PRIMARY KEY(`id`);--> statement-breakpoint
ALTER TABLE `telegram_alerts` ADD `telegramMessageId` int;--> statement-breakpoint
ALTER TABLE `telegram_alerts` DROP COLUMN `toNumber`;--> statement-breakpoint
ALTER TABLE `telegram_alerts` DROP COLUMN `twilioSid`;