---
title: Sign-up and first setup
description: Tell the invite and verification codes apart, set up your business, resume answers and resolve common sign-in problems.
sidebar:
  order: 2
---
The hosted pilot uses invitations. To try the app without an invitation, choose a [test environment](/docs/en/guides/guida-rapida-aziende/). With the local `npm run dev:pilot` command, skip straight to setup.

## Sign up and sign in

1. Open **Create your account** (`/signup`) and enter the complete invite code, your email and a password of at least 12 characters with no leading or trailing spaces. A missing link may mean sign-up is disabled in this environment.
2. Read the terms of service, data processing agreement and privacy notice. If you agree, complete both checkboxes, including separate approval of the clauses in section 15, and create the account.
3. On **Check your email**, enter the six digits in your confirmation email. Pasting with spaces works. Choose **Confirm the email**. If the message is missing, check spam and request a new code. Use the latest one for this step.
4. Choose **Sign in and continue** and use the same address on the sign-in page. If it asks for a code, open the **new sign-in email**. The registration code has already been used.
5. If the app asks you to accept legal documents, open them and review their versions. You can confirm and continue or sign out.

| Message | What to do |
| --- | --- |
| Invalid or expired invitation | Check you copied the whole code. Already created your account? Complete verification or sign in. |
| Email already registered | Use the option to enter the code you received, or sign in at `/login` if the address is confirmed. |
| Incorrect or expired code | Check the address, current step and latest message. Request a fresh code on the screen you are using. |
| Too many attempts | Wait before retrying. Avoid requesting more codes in succession. |

Keep passwords, invites, temporary codes and sign-in links private.

Invited to an existing business? You can join it before setting up your own. See [Your team and Studio](/docs/en/guides/team-e-studio/).

## Set up a developer sandbox

Choose **I'm integrating OpenFatture (developer)**. Name the account if prompted and select one or more test profiles. Each checked profile creates a different sandbox with synthetic fiscal details. A sandbox stays in test mode. You cannot convert it to a real business.

Choose **Create the sandboxes**, then **Open Developers** beside the profile you want. Generate a [test key](/docs/en/api/keys/) there and verify the company ID before importing any records. You can reopen a sandbox through **Studio**.

## Choose who invoices

For an Italian company under ordinary VAT (RF01), choose **Limited company (S.r.l. or S.r.l.s.)**. Select **Flat-rate VAT number (forfettario)** for an individual under RF19. Unavailable options do not start a setup. If you are unsure, check your registration details with your accountant.

### Limited company under ordinary VAT

To practice with fictional details, use the limited company preset in developer setup. Creating the actual company initializes separate live and test profiles. Both start with the same next number in the default `FV` series. Later test edits and number assignments leave the live profile and its counters unchanged.

1. Under **Company details**, choose the legal form. Use the company register extract to enter the legal name, company VAT number and tax code, registered address, REA province and number, paid-in capital, shareholders and company status. Add a contact email and the company’s certified email (PEC). Verify the identifiers and legal name before creating the profile.
2. Under **Invoice settings**, check the default VAT rate, chargeability and who bears stamp duty. You can add an IBAN. Leave additional tax regimes disabled until your accountant confirms them. Even if you enable RF11 or RF18, you still need to select the regime on each relevant invoice.
3. Enter the **next available number** for the initial `FV` series this year, from 1 to 999999999. If the last invoice was 36, enter `37`. Check the previous system for numbered invoices still awaiting an outcome.
4. After creation, use **Profile → Test numbering series → Add series** to test a separate sequence. For `0017/01`, choose the year, enter `01` for the code, `17` for the next number and `4` for minimum digits. Provide the last issue date and earliest permitted date where relevant. Select the series in the editor. The number shown is an estimate until finalization.

The workspace and these new series are in test mode. Use the [S.r.l. API guide](/docs/en/guides/srl/) to compare XML, totals and document numbers. Before sending real invoices, verify the live profile and counters separately and check the [SdI activation requirements](/docs/en/api/sdicoop/).

Use [team permissions](/docs/en/guides/team-e-studio/) to separate drafting, numbering and dispatch. A drafter needs `invoices:write`. Add `company:read` if they also need the configured tax regimes or bank details. It grants access to the full profile. A reviewer can finalize with `invoices:issue`. Give the dispatcher `invoices:read` and `invoices:send` to check and submit the numbered document. Creating a linked credit or debit note requires both write and send permissions.

### Tax identity for an individual under RF19

Enter the 11-digit Italian VAT number, optionally prefixed with `IT`, personal tax code, first and last names and tax address. Preserve leading zeros in the postal code. Use a two-letter province. Choose professional or business and review the business email, which can differ from your sign-in address.

Format checks cannot verify ownership. If a name appears inconsistent with the tax code, check your records before changing any letters.

### How you invoice under RF19

- Choose a pension scheme. A professional in the INPS separate fund can choose whether to add the surcharge. For a professional fund choose its code and any applicable rate, for example `4` or `4.50`. For a healthcare fund also answer the question about services.
- Decide whether to pass stamp duty to the customer when it applies. Open **Why?** for the effect on the preview. If you change activity or scheme, recheck dependent settings.
- Give the **next available number**, 1 through 999999999, for the initial series this year. You can add a default IBAN. The format check cannot verify the account.

## Resume or correct setup

Temporary answers belong to this browser tab and user. Return to the start to **Resume setup** or choose **Clear answers** and confirm. If the browser blocks storage, the app warns you. Complete setup without reloading. Another tab or device may have no copy.

On the summary, select the account that will own this business if you own several. Use the correction link to return to a field. Check identity, fiscal settings, stamp duty, IBAN and numbering before selecting **Create my business**. If the connection drops, look on **Home** for the new business before starting over.

Creation clears the temporary answers. The workspace opens in test mode. Select **Create the first invoice**. For a forfettario profile, follow the [RF19 exercise](/docs/en/guides/forfettario/). You can review settings in **Profile**. Identity and numbering stay protected. If you cannot edit, check the selected business and your role. If someone else has saved changes, load the latest version and reapply only what you still need.

## Before your first live invoice

Before going live, [check preservation for each VAT number](/docs/en/guides/conservazione/). The guide covers the Italian Revenue Agency’s free service and how to check earlier invoices.
