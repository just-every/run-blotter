import { appendEvents } from '../../modules/agent-door/events.ts';
import { adoptPolicy } from '../../modules/agent-door/policy-store.ts';
import type { AgentDoorOptions, ClassId } from '../../modules/agent-door/index.ts';
import { doorRegistry } from './registry.ts';

/** Publish only the class names and revision acknowledged by the signed policy door. */
export async function adoptPolicyWithEvent(request: Request, options: AgentDoorOptions) {
  const runtime = doorRegistry(options);
  const response = await adoptPolicy(runtime, request);
  if (response.ok) {
    const { adopted: { seq, revision }, door } = await response.clone().json<{
      adopted: { seq: number; revision: number | null }; door: { classes: { class: ClassId }[] };
    }>();
    await appendEvents(runtime, [{
      type: 'policy.adopted', uri: `${options.origin}/agents/policy/${seq}`, actor: { kind: 'business' },
      data: { seq, revision, classes: door.classes.map(item => ({ class: item.class })), decision: { revision } },
    }]);
  }
  return response;
}
