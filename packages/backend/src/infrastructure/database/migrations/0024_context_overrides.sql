ALTER TABLE `conversations` ADD `compaction_threshold_explicit` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `conversations` ADD `memory_override` integer;--> statement-breakpoint
ALTER TABLE `conversations` ADD `summary_output_override` integer;--> statement-breakpoint
ALTER TABLE `conversations` ADD `summary_memory_override` integer;--> statement-breakpoint
UPDATE `conversations`
   SET `compaction_threshold_explicit` = 1
 WHERE `compaction_threshold` IS NOT NULL AND `compaction_threshold` != 80;