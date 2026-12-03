/**
 * Shared contracts for the isnad-dag monorepo.
 *
 * Two different naming conventions live here on purpose:
 * - `ChainExtraction` uses snake_case because its keys are dictated by the LLM
 *   prompt / JSON schema in PLAN §6. Do not rename them.
 * - every other schema uses camelCase so the API and the UI stay idiomatic
 *   TypeScript. The Postgres columns are snake_case; the mapping happens in the
 *   data layer, not here.
 */
export * from './schemas/index';
export * from './constants';
export * from './text';
export * from './arabic';
export * from './terms';
