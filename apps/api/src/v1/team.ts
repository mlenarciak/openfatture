import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  accessEvent, accessEventList, ACCOUNT_ROLES, COMPANY_ID, COMPANY_ROLES, companyMemberSchema, employeeScopes, entityOf, grantFields,
  invitationAddress, invitationSchema, JOIN_ID, listQuerySchema, manageableMember, normalizeGrant, subject, teamList, toList, invitationLifetime,
  UnitOfWorkConflict, type Actor, type Company, type CompanyMember, type Grantor, type Invitation, type TeamCommand, type TenantScope,
} from '../repo/index.js';
import { accessManager, mailboxInvitations } from './auth.js';
import { requirePermission } from './authz.js';
import { ulid } from './context.js';
import { ProblemError } from './errors/problem.js';
import type { V1Options } from './index.js';
import { verifiedMailbox } from './invitation-mail.js';
import { matches } from './preconditions.js';
import { json, problemResponses } from './schemas.js';

const companyParams = z.object({ company: z.string().regex(COMPANY_ID).describe('The company whose team to administer.') });
const memberParams = companyParams.extend({ subject: subject.describe('The identity provider subject in the member list.') });
const invitationParams = z.object({ invitation: z.string().regex(JOIN_ID).describe('The pending invitation ID. This is not a bearer token.') });
const versionHeader = z.object({ 'if-match': z.string().optional() });
const exampleMember = { object: 'company_member', subject: 'giulia', email: 'giulia@example.invalid', role: 'member',
  scopes: ['customers:write', 'invoices:write'], created: '2026-12-07T10:00:00.000Z', version: 1 };
const exampleInvite = { object: 'invitation', id: 'join_01JF9B6Z3V8Q4W2N7R5T0YXKCA', company: 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCD',
  email: exampleMember.email, role: 'member', scopes: exampleMember.scopes, created: exampleMember.created, expires_at: '2026-12-14T10:00:00.000Z' };
const lastPage = { object: 'list', has_more: false, next_cursor: null };
const accessEnd = z.iso.datetime().optional().describe('This direct grant ends at the indicated UTC instant. A lapsed membership remains visible to managers.');
const member = z.object({ object: z.literal('company_member'), subject, ...grantFields, access_expires_at: accessEnd, email: z.email().optional(),
  created: z.iso.datetime(), version: z.number().int().positive() }).meta({ id: 'CompanyMember', examples: [exampleMember] });
const invitation = z.object({ object: z.literal('invitation'), id: z.string().regex(JOIN_ID), company: z.string().regex(COMPANY_ID),
  email: z.email(), role: z.enum(COMPANY_ROLES).exclude(['owner']), scopes: employeeScopes.optional(),
  created: z.iso.datetime(), expires_at: z.iso.datetime(), access_expires_at: accessEnd }).meta({ id: 'TeamInvitation', examples: [exampleInvite] });
const page = { object: z.literal('list'), has_more: z.boolean(), next_cursor: z.string().nullable() };
const memberList = z.object({ ...page, data: z.array(member), account_access: z.array(z.object({ subject, role: z.enum(ACCOUNT_ROLES) })) })
  .meta({ id: 'CompanyMemberList', examples: [{ ...lastPage, data: [exampleMember], account_access: [{ subject: 'paolo', role: 'account_owner' }] }], description: 'Direct company members and, separately, inherited account access. An account role grants admin access across that account.' });
const activity = z.object({ ...page, data: z.array(accessEvent) }).meta({ id: 'AccessEventList', examples: [{
  ...lastPage, data: [{ id: 'evt_01JF9B6Z3V8Q4W2N7R5T0YXKCA', created: exampleMember.created, type: 'member.joined',
    actor: { type: 'user', subject: exampleMember.subject }, data: { object: { company: exampleInvite.company, id: exampleMember.subject, role: 'member' } } }],
}] });
const invitationList = z.object({ ...page, data: z.array(invitation) }).meta({ id: 'TeamInvitationList', examples: [{ ...lastPage, data: [exampleInvite] }] });
const inbox = z.object({ object: z.literal('invitation_inbox'), data: z.array(z.object({ invitation, display_name: z.string(), sandbox_only: z.boolean() })) })
  .meta({ id: 'InvitationInbox', examples: [{ object: 'invitation_inbox', data: [{ invitation: exampleInvite, display_name: 'Studio Sintetico', sandbox_only: false }] }] });
const accessDeadline = z.iso.datetime({ offset: true });
const inviteBody = z.strictObject({
  access_expires_at: accessDeadline.optional().describe('Future end of employee, approver, viewer or accountant access. Include a timezone. Omit for no expiry.'),
  email: invitationAddress, role: z.enum(COMPANY_ROLES).exclude(['owner']), scopes: employeeScopes.optional(),
  send_email: z.boolean().optional().describe('Request an email notification in addition to the in-app invitation. Default false.'),
  locale: z.enum(['it', 'en']).optional().describe('Email language, default it.'),
}).refine(value => !value.scopes || value.role === 'member', { path: ['scopes'] })
  .meta({ id: 'InviteMemberRequest', examples: [{ email: 'giulia@example.invalid', role: 'member', scopes: ['customers:write', 'invoices:write'] }] });
const changeBody = z.strictObject({ ...grantFields,
  access_expires_at: accessDeadline.nullable().optional().describe('Preserve by omission, renew with a future timestamp or explicitly remove with null. Changing this field requires a single quoted version in If-Match.'),
}).refine(value => !value.scopes || value.role === 'member', { path: ['scopes'] })
  .meta({ id: 'UpdateMemberRequest', examples: [{ role: 'accountant' }] });
const created = z.object({ invitation, delivery: z.enum(['in_app', 'submitted', 'unavailable']) })
  .meta({ id: 'InvitationCreated', examples: [{ invitation: exampleInvite, delivery: 'in_app' }], description: 'An invitation is always in the inbox. submitted means the mail service accepted the notification. unavailable means use the inbox.' });
const security = [{ session: [] }];
const team = { tags: ['Team'], security, 'x-openfatture-scopes': [] };
const management = { management: true };
const managerSecurity: Record<string, string[]>[] = [{ session: [] }, { api_key: [] }, { api_key_basic: [] }];
const forManagers = (permission: 'members:read' | 'members:invite' | 'members:write') =>
  ({ tags: team.tags, security: managerSecurity, 'x-openfatture-scopes': [permission] });
const linkHeader = { 'x-openfatture-response-headers': { 200: ['Link'] } };
const noContent = (description: string) => ({ 204: z.null().describe(description), ...problemResponses });
const presentMember = (record: CompanyMember) => ({ ...record, version: record.version ?? 1 });
const presentInvitation = (record: Invitation) => invitation.parse(record);
const denied = () => new ProblemError('permission_denied');
const missing = () => new ProblemError('resource_not_found');

function reviewedGrant(request: FastifyRequest, input: z.output<typeof changeBody>, now: Date, before?: CompanyMember) {
  const { access_expires_at, role, scopes } = input;
  const end = access_expires_at === undefined ? before?.access_expires_at : access_expires_at;
  const stamp = end ? Date.parse(end) : null;
  if (stamp !== null && (role === 'admin' || role === 'owner' || !Number.isFinite(stamp) || stamp <= now.getTime() ||
    (!before && invitationLifetime(now.getTime(), end!).ttl * 1000 <= now.getTime()))) {
    throw new ProblemError('validation_failed', { errors: [{
      pointer: '/access_expires_at', code: 'invalid_value', detail: request.locale === 'it'
        ? 'Scegli una scadenza futura per un ruolo senza privilegi di amministrazione. Per rimuoverla usa null nella modifica.'
        : 'Choose a future end for a non-administrative role. To remove an expiry, update the grant with null.',
    }] });
  }
  return normalizeGrant({ role, ...(scopes ? { scopes } : {}), ...(stamp !== null ? { access_expires_at: new Date(stamp).toISOString() } : {}) });
}

export function nextPage(reply: FastifyReply, path: string, limit: number, cursor: string | null) {
  if (cursor) reply.header('Link', `<${path}?${new URLSearchParams({ limit: String(limit), cursor })}>; rel="next"`);
}

export function teamRoutes(app: FastifyInstance, options: V1Options) {
  const { storage, session, sendInvitation } = options;
  const repo = storage.repository;
  const api = app.withTypeProvider<ZodTypeProvider>();
  const now = options.now ?? (() => new Date());

  const checkGrant = (grantor: Grantor, grant: Pick<CompanyMember, 'role' | 'scopes'>) => {
    if (grantor.role === 'management_key' && !manageableMember(grantor, grant)) throw denied();
  };
  async function commit(context: { scope: TenantScope; company: Company; actor: Actor; presentedDigest?: string }, command: TeamCommand) {
    try {
      await repo.unitOfWork(context.scope, context.actor, { administer: 'company', sandbox: context.company.sandbox_only }).commitTeam({ ...command, ...(context.presentedDigest ? { presentedDigest: context.presentedDigest } : {}) });
    } catch (error) {
      if (!(error instanceof UnitOfWorkConflict)) throw error;
      if (error.labels.includes('quota')) {
        const date = now();
        const tomorrow = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1);
        throw new ProblemError('rate_limited', { headers: { 'Retry-After': String(Math.ceil((tomorrow - date.getTime()) / 1000)) } });
      }
      if (error.labels.includes('authority') || error.labels.includes('inherited')) throw denied();
      if (command.kind === 'invite' && error.labels.includes('pending')) throw new ProblemError('invitation_pending');
      throw new ProblemError('access_changed');
    }
  }

  api.get('/companies/:company/access_events', {
    schema: {
      ...team, ...linkHeader, operationId: 'listAccessEvents', summary: 'Review recent access changes', 'x-i18n': { it: { summary: 'Consulta le modifiche agli accessi' } },
      description: 'Company owners and administrators may review 30 days of membership, invitation and company key changes. Session only. The history omits email addresses, secret material, account credentials and invoice activity. Follow next_cursor even after an empty filtered page.',
      params: companyParams, querystring: listQuerySchema, 'x-openfatture-default-sort': 'created desc',
      response: { 200: json('Company access changes.', activity), ...problemResponses },
    },
  }, async (request, reply) => {
    if (request.principal?.type !== 'session') throw denied();
    const access = await accessManager(request, repo, 'members:read', request.params.company);
    const result = await repo.list(await storage.cursors(), accessEventList(access.scope, request.query));
    nextPage(reply, `/v1/companies/${access.company.id}/access_events`, request.query.limit, result.next_cursor);
    return toList(result, row => accessEvent.parse(row));
  });

  api.get('/companies/:company/members', {
    config: management,
    schema: {
      ...forManagers('members:read'), ...linkHeader, operationId: 'listMembers', summary: 'List company members', 'x-i18n': { it: { summary: 'Elenca i membri dell’azienda' } },
      description: 'Owners, admins and management keys with members:read see all direct grants, including expired ones, and independent inherited account roles. A grant is inactive at or after access_expires_at. Inherited access cannot be removed here. Email is present for members who joined by invitation.',
      params: companyParams, querystring: listQuerySchema, 'x-openfatture-default-sort': 'subject asc',
      response: { 200: json('The company team.', memberList), ...problemResponses },
    },
  }, async (request, reply) => {
    const access = await accessManager(request, repo, 'members:read', request.params.company);
    const [result, accounts] = await Promise.all([repo.list(await storage.cursors(), teamList(access.scope, 'members', request.query)), repo.team.administrators(access.account)]);
    nextPage(reply, `/v1/companies/${access.company.id}/members`, request.query.limit, result.next_cursor);
    return { ...toList(result, item => presentMember(entityOf(companyMemberSchema, item))),
      account_access: Object.entries(accounts).map(([id, role]) => ({ subject: id, role })) };
  });

  async function change(request: FastifyRequest, params: z.output<typeof memberParams>, input: z.output<typeof changeBody> | null) {
    const access = await accessManager(request, repo, 'members:write', params.company);
    if (access.grantor.role !== 'management_key' && access.grantor.subject === params.subject) throw denied();
    const before = await repo.storedCompanyMember(access.scope, params.subject);
    if (!before) throw missing();
    const grant = input ? reviewedGrant(request, input, now(), before) : null;
    if (access.grantor.role === 'management_key') {
      checkGrant(access.grantor, before);
      if (grant) checkGrant(access.grantor, grant);
    } else requirePermission(access.subject, 'members.manage', { target_role: before.role, new_role: grant?.role ?? null });
    if (input?.access_expires_at !== undefined && request.headers['if-match'] !== `"${before.version ?? 1}"`) throw new ProblemError('precondition_failed');
    matches(request, presentMember(before));
    await commit(access, { kind: 'change', member: before, grant, grantor: access.grantor });
    const { scopes: _oldScopes, access_expires_at: _oldExpiry, ...rest } = before;
    return { ...rest, ...grant, version: (before.version ?? 1) + 1 };
  }

  api.patch('/companies/:company/members/:subject', {
    config: management,
    schema: {
      ...forManagers('members:write'), operationId: 'updateMember', summary: 'Change a member’s access', 'x-i18n': { it: { summary: 'Modifica i permessi di un membro' } },
      description: 'Replace the role and grants together. Management keys with members:write must cover both the old and new permissions. Only owners can grant or edit owner and admin roles. Nobody can edit themselves or a person with inherited account access here. Only member accepts scopes. Omitting them gives a member draft access. An omitted access_expires_at preserves the existing deadline. To renew an expired grant supply a new deadline. To remove it pass null. Both require the single current quoted version in If-Match. Owner and admin must have no deadline.',
      params: memberParams, headers: versionHeader, body: changeBody, 'x-openfatture-response-headers': { 200: ['ETag'] },
      response: { 200: json('The updated member.', member), ...problemResponses },
    },
  }, async (request, reply) => {
    const updated = await change(request, request.params, request.body);
    reply.header('ETag', `"${updated.version}"`);
    return updated;
  });

  api.delete('/companies/:company/members/:subject', {
    config: management,
    schema: {
      ...forManagers('members:write'), operationId: 'removeMember', summary: 'Remove a company member', 'x-i18n': { it: { summary: 'Rimuovi un membro dell’azienda' } },
      description: 'Remove this person from one company. The same protections as for changing roles apply, including the management key delegation ceiling. Company credentials belong to the company and must be revoked separately.',
      params: memberParams, headers: versionHeader, response: noContent('Membership removed.'),
    },
  }, async (request, reply) => {
    await change(request, request.params, null);
    return reply.code(204).send(null);
  });

  api.get('/companies/:company/invitations', {
    config: management,
    schema: {
      ...forManagers('members:read'), ...linkHeader, operationId: 'listInvitations', summary: 'List pending invitations', 'x-i18n': { it: { summary: 'Elenca gli inviti in sospeso' } },
      description: 'Owners, admins and management keys with members:read can review invitations to this company until they are accepted, declined, revoked or expired.',
      params: companyParams, querystring: listQuerySchema, 'x-openfatture-default-sort': 'email hash asc',
      response: { 200: json('Pending invitations.', invitationList), ...problemResponses },
    },
  }, async (request, reply) => {
    const access = await accessManager(request, repo, 'members:read', request.params.company);
    const result = await repo.list(await storage.cursors(), teamList(access.scope, 'invitations', request.query));
    nextPage(reply, `/v1/companies/${access.company.id}/invitations`, request.query.limit, result.next_cursor);
    return toList(result, row => presentInvitation(entityOf(invitationSchema, row)));
  });

  api.post('/companies/:company/invitations', {
    config: management,
    schema: {
      ...forManagers('members:invite'), operationId: 'inviteMember', summary: 'Invite a person by email', 'x-i18n': { it: { summary: 'Invita una persona tramite email' } },
      description: 'One pending invitation per address per company until the earlier of seven days or access_expires_at, rounded down to the second. The access deadline applies to both modes and remains in force after joining. Admin access cannot expire. Management keys need members:invite and may grant only members, viewers and accountants within their delegation ceiling. The daily limit is 20 per company (UTC). Only owners may invite admins. Invite a future co-owner to a lower role and promote them after acceptance. A member without explicit grants can read company, customers and products and write drafts. No signup code is included. Check delivery before notifying the recipient again.',
      params: companyParams, body: inviteBody,
      response: { 201: json('The invitation and notification status.', created), ...problemResponses },
    },
  }, async (request, reply) => {
    const access = await accessManager(request, repo, 'members:invite', request.params.company);
    const { email, role, send_email, locale } = request.body;
    const date = now();
    const grant = reviewedGrant(request, request.body, date);
    if (access.grantor.role === 'management_key') checkGrant(access.grantor, grant);
    else requirePermission(access.subject, 'members.manage', { target_role: role, new_role: role });
    const invite = invitationSchema.parse({
      object: 'invitation', id: `join_${ulid(date.getTime())}`, company: access.company.id, grantor: access.grantor,
      email, ...grant, created: date.toISOString(), expires_at: new Date(invitationLifetime(date.getTime(), grant.access_expires_at).ttl * 1000).toISOString(),
    });
    await commit(access, { kind: 'invite', invitation: invite });
    let delivery: z.output<typeof created>['delivery'] = send_email ? 'unavailable' : 'in_app';
    if (send_email && sendInvitation) {
      try {
        await sendInvitation({ email, company: access.company.display_name, locale: locale ?? 'it', deadline: invite.expires_at });
        delivery = 'submitted';
      } catch {
        // SDK errors can include the destination address. Keep the durable in-app invitation and return its status.
        request.log.warn({ invitation: invite.id }, 'Team email unavailable');
      }
    }
    return reply.code(201).send({ invitation: presentInvitation(invite), delivery });
  });

  api.delete('/companies/:company/invitations/:invitation', {
    config: management,
    schema: {
      ...forManagers('members:invite'), operationId: 'revokeInvitation', summary: 'Revoke an invitation', 'x-i18n': { it: { summary: 'Revoca un invito' } },
      description: 'Withdraw an invitation from the company and the recipient’s inbox. An invitation to become an admin requires an owner. Management keys need members:invite and a ceiling covering the invitation.',
      params: companyParams.extend(invitationParams.shape), response: noContent('Invitation revoked.'),
    },
  }, async (request, reply) => {
    const access = await accessManager(request, repo, 'members:invite', request.params.company);
    const invite = await repo.team.invitation(access.scope, request.params.invitation);
    if (!invite) throw missing();
    if (access.grantor.role === 'management_key') checkGrant(access.grantor, invite);
    else requirePermission(access.subject, 'members.manage', { target_role: invite.role, new_role: null });
    await commit(access, { kind: 'cancel', invitation: invite, grantor: access.grantor });
    return reply.code(204).send(null);
  });

  api.get('/me/invitations', {
    schema: {
      ...team, operationId: 'listMyInvitations', summary: 'Review invitations to my verified email', 'x-i18n': { it: { summary: 'Consulta gli inviti alla mia email verificata' } },
      description: 'The latest 100 pending invitations for the signed-in person’s verified email, including before they set up a first company. Session only.',
      response: { 200: json('The invitation inbox.', inbox), ...problemResponses },
    },
  }, async request => {
    const { email } = await verifiedMailbox(request, session);
    const invites = await mailboxInvitations(repo, email);
    return { object: 'invitation_inbox' as const, data: invites.map(({ company, invite }) => ({
      invitation: presentInvitation(invite), display_name: company.display_name, sandbox_only: company.sandbox_only,
    })) };
  });

  async function decide(request: FastifyRequest, id: string, kind: 'accept' | 'decline') {
    const { email, subject: sub } = await verifiedMailbox(request, session);
    const [item] = await mailboxInvitations(repo, email, id);
    if (!item) throw missing();
    if (kind === 'accept' && item.invite.grantor.role !== 'management_key' && item.invite.grantor.subject === sub) throw denied();
    await commit({ ...item, actor: { type: 'user', subject: sub } }, { kind, invitation: item.invite, email });
  }
  api.post('/me/invitations/:invitation/accept', {
    schema: {
      ...team, operationId: 'acceptInvitation', summary: 'Accept a team invitation', 'x-i18n': { it: { summary: 'Accetta un invito al team' } },
      description: 'Join one company using the matching verified mailbox. The inviter must still have authority. Existing memberships cannot be overwritten. Refresh GET /v1/me to see the company.',
      params: invitationParams, response: noContent('The company membership was created.'),
    },
  }, async (request, reply) => {
    await decide(request, request.params.invitation, 'accept');
    return reply.code(204).send(null);
  });
  api.post('/me/invitations/:invitation/decline', {
    schema: {
      ...team, operationId: 'declineInvitation', summary: 'Decline a team invitation', 'x-i18n': { it: { summary: 'Rifiuta un invito al team' } },
      description: 'Decline a pending invitation for your verified mailbox without joining the company.',
      params: invitationParams, response: noContent('The invitation was declined.'),
    },
  }, async (request, reply) => {
    await decide(request, request.params.invitation, 'decline');
    return reply.code(204).send(null);
  });
}
