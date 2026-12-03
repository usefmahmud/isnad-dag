/** Thrown by every pipeline stage that is still a placeholder (Phase 1 work). */
export class NotImplementedError extends Error {
  constructor(readonly stage: string) {
    super(`${stage} is not implemented yet — see PLAN.md, phase 1`);
    this.name = 'NotImplementedError';
  }
}
