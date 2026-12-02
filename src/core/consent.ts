export type LocalCapability = 'read' | 'write' | 'execute';

export interface ConsentRequest {
  capability: LocalCapability;
  path?: string;
  content?: string;
  command?: string;
  cwd?: string;
}

export type Grants = Record<string, Partial<Record<LocalCapability, boolean>>>;

export interface ConsentPolicy {
  bypass: Record<string, boolean>;
  grants: Grants;
  /** `agentKey::capability` allowed until the window closes. */
  window: string[];
}

export interface ConsentAnswer {
  allowed: boolean;
  policy: ConsentPolicy;
}

export function isBypassedBy(bypass: Record<string, boolean>, agentKey: string, sessionId?: string): boolean {
  return bypass[`agent:${agentKey}`] === true || (!!sessionId && bypass[`session:${sessionId}`] === true);
}

export function preapproved(policy: ConsentPolicy, agentKey: string, sessionId: string | undefined, capability: LocalCapability): boolean {
  return isBypassedBy(policy.bypass, agentKey, sessionId)
    || policy.window.includes(`${agentKey}::${capability}`)
    || policy.grants[agentKey]?.[capability] === true;
}
