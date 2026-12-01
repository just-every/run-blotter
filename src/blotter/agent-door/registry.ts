import { offers } from '../../modules/agent-door/capabilities.mjs';
import { eventsTool } from '../../modules/agent-door/events.ts';
import { registry } from '../../modules/agent-door/registry.ts';
import type { AgentDoorOptions, Runtime } from '../../modules/agent-door/index.ts';

/** Include the built-in event tool wherever the seed projects the MCP registry. */
export function doorRegistry(options: AgentDoorOptions): Runtime {
  const runtime = { options, tools: registry(options), now: options.now ?? Date.now };
  if (offers(options.capabilities, 'events')) {
    runtime.tools.push(eventsTool(runtime));
    runtime.tools.sort((a,b) => a.name.localeCompare(b.name));
  }
  return runtime;
}
