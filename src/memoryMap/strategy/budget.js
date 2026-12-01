/**
 * How many tokens of story map a prompt may carry for a model (decision D10).
 * This is the test budget: a fixed number of tokens, capped at a share of
 * what the model can take in once the output and prompt text are set aside.
 * The per-manuscript percentage task replaces this function (pass
 * `budgetPolicy` to createMemoryMapModule); nothing else changes.
 *
 * @typedef {(model: import('../../ai/modelCatalog.js').Model, input: {overheadTokens: number}) => number} MemoryBudgetPolicy
 */

/**
 * @param {{memoryTokens: number, maxShareOfAvailable: number, minimumTokens: number}} settings config.budget
 * @returns {MemoryBudgetPolicy}
 */
export function createMemoryBudgetPolicy({ memoryTokens, maxShareOfAvailable, minimumTokens }) {
  return (model, { overheadTokens }) => {
    const available = model.contextSize - model.maxOutputTokens - overheadTokens;
    return Math.max(minimumTokens, Math.min(memoryTokens, Math.floor(available * maxShareOfAvailable)));
  };
}
