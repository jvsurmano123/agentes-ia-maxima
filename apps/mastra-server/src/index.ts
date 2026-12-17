/**
 * `@maxima/mastra-server` — runtime hierárquico de 3 níveis (Mastra + Hono)
 * do Ecossistema Máxima IA.
 */
export { createMaximaRuntime, SimulateChatSchema } from "./runtime.js";
export type {
  CriticalRunResult,
  HandleInboundOptions,
  InboundHandlingResult,
  InboundStatus,
  MaximaRuntime,
  MaximaRuntimeOptions,
  ResumeCriticalInput,
  ResumeCriticalResult,
  SimulateChatInput,
} from "./runtime.js";
export { createApp, bearerAuth } from "./app.js";
export * from "./config.js";
export * from "./context.js";
export {
  AGENT_CATALOG,
  buildHierarchyTree,
  directorOf,
  getAgentDefinition,
  listAgentsByTier,
  listCatalogSkillIds,
  listDirectors,
  listSpecialists,
  requireAgentDefinition,
  validateCatalog,
  type HierarchyNode,
  type MaximaAgentDefinition,
} from "./hierarchy/catalog.js";
export * from "./hierarchy/router.js";
export * from "./processors/guardrails.js";
export {
  AUDITOR_OUTPUT_CONTRACT,
  createHierarchyAgents,
  MAXIMA_HITL_APPROVALS_KEY,
  resolveSpecialistTools,
  type AgentFactoryDeps,
  type HierarchyAgents,
} from "./agents/factory.js";
export { runAgent, type AgentRunResult, type RunAgentOptions } from "./agents/execution.js";
export {
  DynamicAgentManager,
  SkillValidationError,
  explicitModelOf,
  toAgentDefinition,
  type DynamicAgentManagerDeps,
  type EffectiveCatalog,
  type OrgAgentGraph,
} from "./agents/dynamic-manager.js";
export { formatTrainingInstructions, selectActiveOrgSkills } from "./agents/factory.js";
export * from "./models/model-resolver.js";
export * from "./models/scripted-model.js";
export * from "./memory/memory.js";
export * from "./workflows/deterministic-validator.js";
export * from "./workflows/three-layer-audit.js";
export * from "./workflows/architect-sandbox.js";
export * from "./scheduler/cron-dispatcher.js";
