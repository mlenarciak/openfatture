import { useEffect, useRef, useState } from 'react';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { boundV1, unwrap } from '@/api/v1-client';
import { canonical } from '@/lib/checksum';
import { saveBlob } from '@/lib/download';
import { rightsFor, useRights } from '../access/rights';
import { assertCurrent, useBilling } from './billing';
import { changed, samePreview, validate, verifiedDraft, type Kind, type Message, type Preview, type Report, type Selection } from './activity-model';

type Cursors = { courtesy?: string | null; reminder?: string | null; payments?: string | null };
type Action = { type: 'preview'; selection: Selection } | { type: 'prepare'; review: Preview }
  | { type: 'draft'; row: Message } | { type: 'report'; row: Message; input: Report };
type Feedback = 'prepared' | 'captured' | 'saved' | 'recorded';

export function useActivity(company: string, invoice?: string, credit = false, mailbox?: Kind) {
  const { api, live, mode, session, keys } = useBilling(company);
  const scope = { company, live, invoice };
  const path = { id: invoice ?? '' };
  const { collections, prepareMessage } = useRights();
  const canWrite = prepareMessage && !!invoice;
  const money = collections && !credit;
  const cache = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState<Preview>();
  const [error, setError] = useState<unknown>();
  const [feedback, setFeedback] = useState<Feedback>();
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  async function operator(signal: AbortSignal) {
    if (session) await assertCurrent(session, signal);
    const me = await unwrap(boundV1().GET('/v1/me', { signal }));
    const current = me.memberships?.companies.find(grant => grant.id === company);
    if (!current || !me.user?.subject || me.credential.type !== 'session' || (session && session.subject !== me.user.subject) ||
        (live && current.sandbox_only !== false)) throw changed();
    const effective = rightsFor(current);
    if (!effective.communications || effective.collections !== collections || effective.prepareMessage !== prepareMessage) throw changed();
    return { subject: me.user.subject, role: current.role, account: current.account, scopes: current.scopes };
  }

  const prefix = [...keys.balances(company), 'activity'];
  const query = useInfiniteQuery({
    queryKey: [...prefix, invoice, mailbox, session?.subject, collections, prepareMessage, credit],
    initialPageParam: {} as Cursors,
    retry: false, gcTime: 0, refetchOnWindowFocus: false,
    queryFn: async ({ signal, pageParam: p }) => {
      const who = await operator(signal);
      async function history(kind: Kind) {
        const cursor = p[kind];
        if (cursor === null || (kind === 'reminder' && !money) || (mailbox && kind !== mailbox)) return;
        const query = { kind, limit: 10, cursor };
        const result = invoice
          ? await unwrap(api.GET('/v1/invoices/{id}/communications', { params: { path, query }, signal }))
          : await unwrap(api.GET('/v1/test_mail', { params: { query }, signal }));
        for (const row of result.data) validate(row, scope, kind);
        if (result.has_more !== !!result.next_cursor || (cursor && result.next_cursor === cursor)) throw changed();
        return result;
      }
      async function payments() {
        if (!money || !invoice || p.payments === null) return;
        const result = await unwrap(api.GET('/v1/invoices/{id}/payments', {
          params: { path, query: { limit: 10, cursor: p.payments } }, signal,
        }));
        if (result.data.some(row => row.livemode !== live || row.company !== company || row.document !== invoice || row.side !== 'receivable') ||
            result.has_more !== !!result.next_cursor || (p.payments && result.next_cursor === p.payments)) throw changed();
        return result;
      }
      const [copies, reminders, cash] = await Promise.all([history('courtesy'), history('reminder'), payments()]);
      const next = { courtesy: copies?.next_cursor ?? null, reminder: reminders?.next_cursor ?? null, payments: cash?.next_cursor ?? null };
      return { who, messages: [...(copies?.data ?? []), ...(reminders?.data ?? [])], payments: cash?.data ?? [], next };
    },
    getNextPageParam: last => Object.values(last.next).some(Boolean) ? last.next : undefined,
  });
  const pages = query.data?.pages ?? [];
  const who = pages[0]?.who;
  const mismatch = pages.some(item => canonical(item.who) !== canonical(who));
  const rows = mismatch ? undefined : { messages: pages.flatMap(item => item.messages), payments: pages.flatMap(item => item.payments) };
  function reset() { setError(undefined); setFeedback(undefined); setReview(undefined); }
  async function run(action: Action) {
    if (request.current || !who || !canWrite || !invoice || mismatch) return;
    const { signal } = request.current = new AbortController();
    const check = async () => {
      if (canonical(await operator(signal)) !== canonical(who) || signal.aborted) throw changed();
    };
    setBusy(true);
    reset();
    try {
      await check();
      if (action.type === 'preview') {
        const result = await unwrap(api.POST('/v1/invoices/{id}/communications/preview', { params: { path }, body: action.selection, signal }));
        validate(result, scope, action.selection.kind);
        if (result.language !== action.selection.language || result.object !== 'communication_preview') throw changed();
        if (!signal.aborted) setReview(result);
        return;
      }
      if (action.type === 'draft') {
        const file = await unwrap(api.GET('/v1/invoices/{id}/communications/{message}/draft', {
          params: { path: { ...path, message: action.row.id } }, signal,
        }));
        const blob = await verifiedDraft(file, action.row);
        await check();
        saveBlob(blob, file.file_name);
        setFeedback('saved');
        return;
      }
      if (action.type === 'prepare') {
        const { review_token, kind, language } = action.review;
        if (!review_token || action.review !== review) throw changed();
        const result = await unwrap(api.POST('/v1/invoices/{id}/communications', {
          params: { path }, body: { kind, language, review_token, recipient_reviewed: true, content_reviewed: true }, signal,
        }));
        validate(result, scope, kind);
        if (!samePreview(result, action.review, who.subject)) throw changed();
        if (!signal.aborted) setFeedback(live ? 'prepared' : 'captured');
      } else {
        const result = await unwrap(api.POST('/v1/invoices/{id}/communications/{message}/observations', {
          params: { path: { ...path, message: action.row.id } }, body: action.input, signal,
        }));
        validate(result, scope, action.row.kind);
        const proof = result.observations.find(event => event.version === action.input.version + 1);
        if (result.id !== action.row.id || proof?.status !== action.input.status || proof.actor.type !== 'user' ||
            proof.actor.id !== who.subject || proof.evidence_sha256 !== action.input.evidence_sha256 || proof.observed_on !== action.input.observed_on) throw changed();
        if (!signal.aborted) setFeedback('recorded');
      }
    } catch (issue) { if (!signal.aborted) setError(issue); }
    finally {
      if (!signal.aborted && action.type !== 'preview') await cache.invalidateQueries({ queryKey: prefix });
      if (!signal.aborted) setBusy(false);
      request.current = null;
    }
  }
  return { query, rows, who, live, mode, canWrite, money, busy, review, error, feedback, reset, run };
}
export type ActivityData = ReturnType<typeof useActivity>;
