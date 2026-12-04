# Blotter MCP tools

<!-- Generated from agent-surface.json by scripts/contract-docs.mjs. -->

Connect to `/mcp` on the Blotter installation using its authorized bearer credential.
The authenticated `tools/list` reflects the active company policy. The practice coordinator
reads scoped work and prepares drafts for the appropriate person to decide.

| Tool | Scope | Operation | Classes | Contract clauses |
| --- | --- | --- | --- | --- |
| `blotter.context.read` | `context:read` | Read | standard | AGENT-001, ACCESS-001 |
| `blotter.proposals.rollforward` | `proposals:write` | Prepare | standard | AGENT-001, WORK-002 |
| `blotter.proposals.reminder` | `proposals:write` | Prepare | standard | AGENT-001, PORTAL-001 |
| `blotter.proposals.export` | `proposals:write` | Prepare | standard | AGENT-001, BILL-001 |
| `blotter.readiness.read` | `readiness:read` | Read | sensitive | READY-001, AGENT-001 |
| `blotter.readiness.prepare` | `readiness:write` | Prepare | standard | READY-001, AGENT-001 |
| `blotter.learning.evidence` | `learning:read` | Read | sensitive | LEARN-001, AGENT-001 |
| `blotter.learning.prepare` | `learning:write` | Prepare | standard | LEARN-001, AGENT-001 |
| `blotter.learning.read` | `learning:read` | Read | sensitive | LEARN-001, AGENT-001 |

See [Agent access](agent-access.md) for grants and approvals and open `/docs/agents`
on the installation for the current tool schemas.
