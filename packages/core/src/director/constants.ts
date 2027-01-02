/** Default step budget for deterministic and AI-assisted plans. */
export const DEFAULT_MAX_STEPS = 16;

/**
 * How many pages one demonstration may move through: the opening page, one
 * related page and one more from there. The step budget is enforced separately,
 * so a small project simply ends earlier.
 */
export const MULTI_PAGE_LIMIT = 3;
