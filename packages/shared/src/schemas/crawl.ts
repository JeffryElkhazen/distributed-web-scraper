import { z } from 'zod';

export const siteIdSchema = z.enum(['books-toscrape', 'librivox', 'standardebooks', 'test-server']);

export const crawlModeSchema = z.enum(['full', 'incremental']);
export const crawlStatusSchema = z.enum(['queued', 'running', 'completed', 'failed', 'cancelled']);
export const documentStatusSchema = z.enum(['active', 'removed']);
export const userRoleSchema = z.enum(['admin', 'viewer']);

export type SiteId = z.infer<typeof siteIdSchema>;
export type CrawlMode = z.infer<typeof crawlModeSchema>;
export type CrawlStatus = z.infer<typeof crawlStatusSchema>;
export type DocumentStatus = z.infer<typeof documentStatusSchema>;
export type UserRole = z.infer<typeof userRoleSchema>;
