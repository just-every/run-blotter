import type { AgentEvent, EventActor, ResourceDefinition } from '../../modules/agent-door/index.ts';
import { id, stmt, visibleJobParams, visibleJobSql, type Actor } from '../model.ts';

const jobUri = 'blotter://jobs/';
type ReviewAction = 'job.submitted' | 'job.returned' | 'job.reviewed' | 'job.signed_off';

/** Insert alongside the guarded native transition. Review notes belong only to the job. */
export function jobReviewEvent(db: D1Database, actor: Pick<Actor, 'id' | 'name' | 'automation'>,
  jobId: string, type: ReviewAction, at: string, revision: string) {
  const person = { id: actor.id, name: actor.name };
  let eventActor: EventActor = { kind: 'person', person };
  if (actor.automation) {
    const agent = { id: actor.automation.ruleId, name: 'Blotter automation' };
    eventActor = { kind: 'agent', agent, for: person, label: `${agent.name} for ${person.name}` };
  }
  const event: AgentEvent = {
    id: id(), type, uri: jobUri + jobId, at,
    actor: eventActor,
  };
  return stmt(db, `INSERT INTO agent_door_events(id,uri,event)
    SELECT ?,?,? FROM b_jobs WHERE id=? AND revision=?`, event.id, event.uri, JSON.stringify(event), jobId, revision);
}

/** The door resolves the current sponsor before each call and checks this resource for every event. */
export const reviewJobResource: ResourceDefinition = {
  uriTemplate: jobUri + '{id}', name: 'Job review status', scope: 'context:read', classes: ['standard'],
  classify: () => [{ class: 'standard', facts: { measure: 1 } }],
  async read(uri, ctx) {
    const record = await stmt(ctx.db, `SELECT b_jobs.id, b_jobs.status FROM b_jobs
      JOIN b_clients ON b_clients.id=b_jobs.client_id
      WHERE b_jobs.id=? AND b_clients.erased_at IS NULL AND ${visibleJobSql}`,
      uri.slice(jobUri.length), ...visibleJobParams(ctx.person)).first();
    return record ? { json: record } : null;
  },
};
