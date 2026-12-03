/**
 * constants.ts
 *
 * Shared string keys and magic numbers used across the renderer.
 * - localStorage keys for AI chat, script command args, and launcher history
 * - Global error messages and numeric limits
 *
 * Add new app-wide constants here instead of scattering them in individual files.
 */

export const AI_CHAT_STORAGE_KEY = 'sc.aiChat.conversations';
export const SCRIPT_CMD_ARGS_KEY_PREFIX = 'sc-script-cmd-args:';
export const LAST_LAUNCHER_QUERY_KEY = 'sc-last-launcher-query';
export const MAX_LAUNCHER_QUERY_HISTORY = 50;
export const MAX_RECENT_COMMANDS = 30;
export const NO_AI_MODEL_ERROR = 'No AI model available. Configure one in Settings -> AI.';
