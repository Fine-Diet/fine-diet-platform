import { EXTERNAL_SCOPES, type ExternalScope } from '@/lib/memberApi/oauth/constants';

/**
 * Tools an external Member MCP token may see. First-party scopes such as
 * `food.write`, `plan.write`, `pantry.write`, and `grocery.write` are absent
 * on purpose. They stay on the cookie session.
 */
const TOOLS_BY_SCOPE: Record<ExternalScope, readonly string[]> = {
  'food.read': ['search_foods'],
  'journal.read': ['get_food_log'],
  'journal.write': ['preview_food_log', 'commit_food_log', 'correct_food_log_entry', 'undo_food_log_entry'],
};

export function externalToolNames(scopes: readonly string[]): string[] {
  const names: string[] = [];
  for (const scope of EXTERNAL_SCOPES) {
    if (!scopes.includes(scope)) continue;
    for (const name of TOOLS_BY_SCOPE[scope]) {
      if (!names.includes(name)) names.push(name);
    }
  }
  return names;
}
