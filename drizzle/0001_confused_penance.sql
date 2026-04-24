CREATE TABLE `negotiations` (
	`id` int AUTO_INCREMENT NOT NULL,
	`vehicleId` int NOT NULL,
	`askingPrice` int NOT NULL,
	`ourOffer` int,
	`dealerCounter` int,
	`targetPrice` int,
	`tradeInOffered` boolean DEFAULT false,
	`tradeInValue` int,
	`round` int DEFAULT 1,
	`outcome` enum('in_progress','accepted','rejected','stalled','walked_away') DEFAULT 'in_progress',
	`notes` text,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `negotiations_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `outreach_emails` (
	`id` int AUTO_INCREMENT NOT NULL,
	`vehicleId` int NOT NULL,
	`direction` enum('outbound','inbound') NOT NULL,
	`toEmail` varchar(320),
	`fromEmail` varchar(320),
	`subject` text,
	`body` text NOT NULL,
	`templateType` varchar(64),
	`sendgridMessageId` varchar(256),
	`status` enum('queued','sent','delivered','failed','received') DEFAULT 'queued',
	`sentAt` timestamp,
	`receivedAt` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `outreach_emails_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `search_runs` (
	`id` int AUTO_INCREMENT NOT NULL,
	`startedAt` timestamp NOT NULL DEFAULT (now()),
	`completedAt` timestamp,
	`status` enum('running','completed','failed') DEFAULT 'running',
	`sourcesChecked` text,
	`listingsFound` int DEFAULT 0,
	`newListings` int DEFAULT 0,
	`emailsSent` int DEFAULT 0,
	`alertsSent` int DEFAULT 0,
	`errorLog` text,
	CONSTRAINT `search_runs_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `vehicles` (
	`id` int AUTO_INCREMENT NOT NULL,
	`vin` varchar(20),
	`source` varchar(64) NOT NULL,
	`sourceUrl` text NOT NULL,
	`externalId` varchar(128),
	`year` int NOT NULL,
	`make` varchar(64) NOT NULL,
	`model` varchar(128) NOT NULL,
	`trim` varchar(128),
	`mileage` int,
	`price` int NOT NULL,
	`color` varchar(64),
	`drivetrain` varchar(32),
	`fuelType` varchar(32),
	`titleStatus` varchar(32),
	`gvwr` int,
	`transmission` varchar(32),
	`dealerName` text,
	`dealerEmail` varchar(320),
	`dealerPhone` varchar(32),
	`dealerCity` varchar(128),
	`dealerState` varchar(8),
	`dealerZip` varchar(16),
	`status` enum('new','contacted','negotiating','pending_approval','approved','closed','walked_away','stale') NOT NULL DEFAULT 'new',
	`meetsAllCriteria` boolean DEFAULT false,
	`isUnder38k` boolean DEFAULT false,
	`notes` text,
	`firstSeenAt` timestamp NOT NULL DEFAULT (now()),
	`lastCheckedAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `vehicles_id` PRIMARY KEY(`id`),
	CONSTRAINT `vehicles_vin_unique` UNIQUE(`vin`)
);
--> statement-breakpoint
CREATE TABLE `whatsapp_alerts` (
	`id` int AUTO_INCREMENT NOT NULL,
	`vehicleId` int,
	`toNumber` varchar(32) NOT NULL,
	`message` text NOT NULL,
	`alertType` varchar(64),
	`twilioSid` varchar(128),
	`status` enum('queued','sent','delivered','failed') DEFAULT 'queued',
	`sentAt` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `whatsapp_alerts_id` PRIMARY KEY(`id`)
);
