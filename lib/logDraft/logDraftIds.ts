import { createHash } from 'crypto';

/**
 * Journal id for one Log Draft item. The same session and draft id always
 * produce the same id, so a retry finds the row instead of inserting another.
 */
export function logDraftJournalId(sessionId: string, draftEntryId: string): string {
  const hex = createHash('sha256')
    .update(`fine-diet-log-draft-v1:${sessionId}:${draftEntryId}`)
    .digest('hex')
    .slice(0, 32)
    .split('');
  hex[12] = '5';
  hex[16] = ['8', '9', 'a', 'b'][parseInt(hex[16], 16) % 4];
  return `${hex.slice(0, 8).join('')}-${hex.slice(8, 12).join('')}-${hex
    .slice(12, 16)
    .join('')}-${hex.slice(16, 20).join('')}-${hex.slice(20).join('')}`;
}
