import type { MemberContext } from './foodLogService';
import type { createMemberApi } from './foodLogService';

type Api = ReturnType<typeof createMemberApi>;

export const MEMBER_API_V1_TOOLS = [
  'search_foods',
  'get_food_log',
  'preview_food_log',
  'commit_food_log',
  'correct_food_log_entry',
  'undo_food_log_entry',
] as const;

export type MemberToolName = (typeof MEMBER_API_V1_TOOLS)[number];

/**
 * In-process tool dispatch. The HTTP MCP route does not call this until
 * resource-specific token containment is proven.
 */
export async function dispatchMemberTool(
  api: Api,
  ctx: MemberContext,
  name: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  switch (name) {
    case 'search_foods':
      return api.searchFoods(ctx, args.q, args.limit);
    case 'get_food_log':
      return api.getFoodLog(ctx, args.date);
    case 'preview_food_log':
      return api.previewFoodLog(ctx, args);
    case 'commit_food_log':
      return api.commitFoodLog(ctx, args);
    case 'correct_food_log_entry':
      return api.correctFoodLogEntry(ctx, args);
    case 'undo_food_log_entry':
      return api.undoFoodLogEntry(ctx, args);
    default:
      throw new Error('Unknown member tool.');
  }
}
