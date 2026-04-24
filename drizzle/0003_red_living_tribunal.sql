CREATE TABLE `agent_settings` (
	`id` int AUTO_INCREMENT NOT NULL,
	`key` varchar(128) NOT NULL,
	`value` text NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `agent_settings_id` PRIMARY KEY(`id`),
	CONSTRAINT `agent_settings_key_unique` UNIQUE(`key`)
);
