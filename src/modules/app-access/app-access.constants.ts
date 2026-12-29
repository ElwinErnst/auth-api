/**
 * ForbiddenException message thrown by every login path (password, passkey)
 * when AppAccessService.hasAccess denies a requested clientAppId. Shared so a
 * future wording change is one edit instead of hunting every call site.
 */
export const APP_ACCESS_DENIED_MESSAGE = 'No access to this app';
