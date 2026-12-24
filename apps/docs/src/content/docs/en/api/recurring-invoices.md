---
title: Recurring invoice drafts
description: Review an issued invoice, schedule recurring drafts, pause or skip a cycle and recover the same draft after an interruption.
sidebar:
  order: 4.14
---

A schedule belongs to one company and mode. It records a finite calendar and the terms of a repeat sale. Drafts can be requested one at a time, by an integration or by an optional hosted worker. Creating the plan alone does not run a background job. **The schedule never numbers, sends or charges.** Review each new draft through the [ordinary invoice workflow](/docs/en/api/invoices/).

## Choose access and release

- Reading requires `recurring_invoices:read` and `invoices:read`. A preview also needs `customers:read`. Choosing write includes the corresponding read permission.
- Creating a schedule or generating a draft requires `recurring_invoices:write`, `invoices:write` and `customers:read`. Pausing, skipping, resuming and cancelling need schedule write and invoice read. Only explicitly scoped staff, managers, approvers and individual company keys can manage schedules. Accountants can read. Account keys, agents and unrestricted legacy keys cannot use these operations.
- Choose `review_each` to require a reviewed draft request with `draft_checked: true` every time. Choose `draft_only` to also permit a company key to request due drafts with `execution: "runner"`. On a runner request omit `draft_checked`. Configure any timer in your integration. Leave issue and send permissions off that key.

## Review a template and calendar

Read `GET /v1/invoices/{id}`. Use an issued TD01 with a confirmed RC or MC, a saved domestic customer, RF01 or RF19 and a positive total. Public bodies, health services excluded from SdI, special regimes, dated line periods, document references, overrides of the XML, linked adjustments and drafts originating from another schedule are excluded.

Send `POST /v1/recurring_invoices/preview`. Replace the specimen ID, version, hash and dates with current values. The first adjusted date must be after the original sale and on or after today in Rome.

```json
{
  "reference": "RIN-2026-01",
  "source": {
    "id": "inv_01JF9B6Z3V8Q4W2N7R5T0YXKCB",
    "version": 5,
    "review_hash": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  },
  "release_policy": "review_each",
  "cadence": {
    "start_date": "2026-12-08",
    "interval": "monthly",
    "cycles": 12,
    "short_month": "last_day",
    "weekend": "next_monday"
  }
}
```

Check `template`, a calculation dated today for review, plus `calendar` for the actual draft and payment dates. Description text is copied, so check for old months or order numbers. Free-form notes, client reference, metadata and source number do not carry over. The original payment interval of 0–366 calendar days is applied to each adjusted draft date. No payment deadline is invented when absent.

- Choose `monthly`, `quarterly` or `yearly` and 1–120 slots. The original day is the anchor for every slot.
- When that day is missing, `last_day` uses the end of the month. `skip` records `missing_day` in the calendar and consumes the slot. Neither choice changes the original day in later months.
- `keep` uses the selected date. `next_monday` or `previous_friday` shifts a Saturday or Sunday, even across a month or year. The calendar ignores public holidays. Draft dates are operational reminders. Check the date of the transaction and the relevant deadlines before numbering.

After review, post the **same fields** to `POST /v1/recurring_invoices` with `review_sha256` from the preview and `terms_checked: true`. A new plan returns 201. Repeating the request with the same actor, reference and body returns 200 with its current state. Only one active or paused plan is allowed per source invoice.

## Read schedules in the workspace

Open **Invoices → Recurring invoices** in the selected company. Filter by status, due today or overdue. Open a row to compare the original invoice, customer, amount, reviewed template, scheduled dates and payment dates. Each generated document links back to its cycle. Editing or deleting it does not free the date. If an automatic plan is on hold, check the reason above the calendar.

The register uses `GET /v1/recurring_invoices`. Each list item includes `customer_name` from the reviewed template. Only the detail response contains the full template and history.

## Set up from an issued invoice

On an eligible issued invoice choose **Schedule drafts**. If an active or paused plan already exists, follow its link. Otherwise enter a reference, first date, frequency, cycle count, short-month rule, weekend adjustment and release policy. Choose **Review schedule**. Compare the first adjusted date, payment deadlines, customer, line text and totals. Editing settings clears the review.

Save only after confirming the preview. Allowing automatic requests also needs an explicit second confirmation. This gives scoped integrations permission to request drafts. An Openfatture background schedule needs the separate authorisation below. If the reply is interrupted, retry the same form or reopen the original invoice and check for the plan.

Integrations can look up the single open plan with `?source=inv_…&status=active` and, if absent, `?source=inv_…&status=paused`. The first page in each lookup uses the source claim directly. The creation transaction still checks exclusivity.

## Work through a cycle in the workspace

From **Invoices → Recurring invoices**, open a schedule. The adjusted date in Rome determines when **Create draft** is available. Review the customer, date and amount, tick the confirmation and save. **Review draft** opens the unnumbered invoice. Issuing and sending are separate actions.

- **Pause** stops new requests, including automation. **Resume** uses the original dates. If one has passed, use **Skip cycle** for that date first. Skipping permanently consumes one cycle, even if its date is in the future.
- **Cancel schedule** ends the remaining cycles. Existing drafts, invoices and history remain. If the page lost the reply, refresh the calendar before repeating any action. Follow the document link in the completed cycle.
- On a schedule that allows integration requests, only a direct company owner can choose **Enable automatic drafts**. Check availability, review the terms and confirm separately. The service can prepare a draft today if it is due. **Revoke authorisation** stops Openfatture's background worker. Permitted integrations can still request drafts from an active schedule. Pause it to stop those requests too. Resuming never renews an owner grant.

A colleague with management permission can pause, resume, skip or cancel. Drafts additionally require customer read and invoice write access. An accountant can follow the calendar and open the linked invoices.

## Authorise hosted drafts

Where the service is configured, a direct company owner can let Openfatture prepare unnumbered drafts. Use your signed-in session and select the company and mode. API keys cannot grant access. In production the direct SdI connection must already be active.

1. Open a current `draft_only` plan and review its template and dates. Read `GET /v1/recurring_invoices/{id}/automation`. Match the company, mode, version and `state_sha256` against the plan. Check `available` and `reason`. If the service is unavailable you can still make explicit draft requests on eligible plans.
2. Post the current `version`, `state_sha256` and `review_sha256` with `enabled: true` and `confirmed: true` to the same URL. Check for `automation.status` equal to `enabled` on the returned plan. While enabled the worker handles due dates. Disable it before requesting or skipping a draft yourself.
3. Follow the plan’s `history`. A delayed or repeated check uses the current day in Rome. A missed date, a change to the owner’s membership, company, parties or fiscal terms can pause the plan with `automation.status` equal to `held`. Check `automation.reason` and the next date. Resolve missed sales separately and skip any overdue slots before resuming.
4. To revoke access, post the latest fields from step 2 with `enabled: false`. Pausing or cancelling also revokes access. Resuming requires a new grant for hosted drafts. Revocation does not remove previously created drafts. After an interrupted reply, read the plan again before deciding whether anything is missing.

## Generate a draft

List `GET /v1/recurring_invoices?due=today` and `?due=overdue`. Follow `next_cursor` even on empty filtered pages. Read `GET /v1/recurring_invoices/{id}` and compare the company, mode, state, calendar and reviewed terms. On `next.draft_on` in Rome, send `POST /v1/recurring_invoices/{id}/drafts`. Substitute the current version, state digest, `next.occurrence_key` and total.

```json
{
  "version": 1,
  "state_sha256": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  "occurrence_key": "rcr_01JF9B6Z3V8Q4W2N7R5T0YXKCB/001",
  "expected_total": "122.00",
  "execution": "reviewed",
  "draft_checked": true
}
```

Find the matching key in `history`. Follow `history[].invoice` to the current document. Its `origin_recurrence` keeps the source, cycle and original draft hash. Edits can change the invoice review hash. After a lost reply repeat the same request as the same actor. A later deletion keeps the history link and the slot consumed. A second plan cannot create a draft for the same source and date.

## Resolve exceptions

Post `version`, `state_sha256`, `confirmed: true` and an `action` to `/v1/recurring_invoices/{id}/actions`. Use `pause`, `resume`, `skip` or `cancel`. Only `skip` also requires `occurrence_key` for the next slot. Pausing keeps the dates. Review and explicitly skip missed slots before resuming. No backdating or automatic catch-up. Resolve any missed real sale separately.

A 409 requires a fresh read. Recheck the actor, state, template, buyer, issuer, fiscal rules, target date and documents already generated. If the terms or cadence must change, pause and check what was billed, cancel the old plan and review a replacement with a new reference. Cancellation is final and leaves previous drafts and invoices untouched. If a changed customer or tax treatment makes the original ineligible, use a separately reviewed sale.
