# Cookie notice

This notice explains which cookies and similar technologies OpenFatture uses and why.
It applies to the app [openfatture.com](https://openfatture.com), the API [api.openfatture.com](https://api.openfatture.com), the [documentation](/docs/en/) and the sign-in pages.

## What cookies and similar technologies are

Cookies are small text files that a website saves in your browser and that the browser sends back to the website with every later request.
Similar technologies, such as localStorage and sessionStorage, let a website save data in the browser: localStorage keeps it until it is deleted, sessionStorage until the browser tab is closed.

## Technical cookies only, no banner

OpenFatture uses only strictly necessary (technical) cookies and browser storage.
They let you sign in, keep you signed in and tell you when your session has ended, keep what you type during sign-up and while you set up your business, make the public demo work and remember the language and theme you choose, and the open sections of the documentation menu.
We use no analytics, profiling, advertising or third-party cookies, no tracking pixels and no social network widgets.
Technical cookies, and browser storage used for the same purposes, do not require your consent (art. 122(1) of d.lgs. 196/2003, the Italian Data Protection Code; Garante per la protezione dei dati personali, "Linee guida cookie e altri strumenti di tracciamento", 10 June 2021).
This is why we do not ask for your consent and show no cookie banner.

## List of cookies and data saved in the browser

This is the complete list.

| Name | Where (domain) | Purpose | Duration | Type |
| --- | --- | --- | --- | --- |
| Amazon Cognito sign-in cookies (names set by Amazon Cognito) | The Amazon Cognito sign-in pages (a subdomain of amazoncognito.com) | Complete the sign-in: session of the sign-in flow and protection against cross-site request forgery (CSRF) | Set by Amazon Cognito | Technical cookies |
| __Host-of_rt | api.openfatture.com (this host only) | Keeps you signed in: holds the refresh token of your sign-in, encrypted and out of reach of the page's scripts, with which the app gets new access tokens when they expire, when you reload the page and in a new tab | At most 30 days from sign-in, never extended; deleted when you sign out or when the app finds that the session has ended | Technical cookie, first-party (HttpOnly, Secure, SameSite=Strict) |
| openfatture.signed-in | openfatture.com | Records that this browser may hold the __Host-of_rt cookie: the app tries to restore a sign-in only when it is present, and the other open tabs follow a sign-in or a sign-out; it is not a credential | Until you sign out or the app finds that the session has ended; otherwise until you delete the site's data from your browser | localStorage, technical |
| openfatture.session-ended | openfatture.com | Tells the sign-in page of this tab that the session ended while the workspace was open, so that it says so | Removed when the sign-in page opens; at most until the tab is closed | sessionStorage, technical |
| openfatture.session-ended | openfatture.com | Tells the other open tabs that the session ended while the workspace was open, so that their sign-in page says so | Used only in the 10 seconds after it is written; deleted at your next sign-out; otherwise kept until you delete the site's data from your browser | localStorage, technical |
| openfatture.pkce | openfatture.com | Verification code used during sign-in | Removed after sign-in; at most until the tab is closed | sessionStorage, technical |
| openfatture.locale | openfatture.com | Remembers the language you choose | Until you delete the site's data from your browser | localStorage, technical |
| openfatture.theme | openfatture.com | Remembers the light or dark theme you choose | Until you delete the site's data from your browser | localStorage, technical |
| openfatture.sign-up | openfatture.com | Remembers the email address you are confirming during sign-up, so the verification-code page shows it even if you reload it | Removed when you sign in after confirming; at the latest when the tab is closed | sessionStorage, technical |
| openfatture.onboarding | openfatture.com | Keeps the answers you give while you set up your business (for example VAT number, tax code and address), so they are not lost if you reload the page | Removed when the business is created or when you sign out; at the latest when the tab is closed | sessionStorage, technical |
| openfatture.public-demo | openfatture.com | Shows that you are using the public demo | Until the tab is closed | sessionStorage, technical |
| openfatture.browser-demo.v1 | openfatture.com | Invented sample data of the public demo, which stay in the browser tab | Until the tab is closed | sessionStorage, technical |
| starlight-theme | openfatture.com (documentation pages) | Remembers the theme you choose in the documentation | Until you delete the site's data from your browser | localStorage, technical |
| sl-sidebar-state | openfatture.com (documentation pages) | Remembers which sections of the documentation menu are open | Until the tab is closed | sessionStorage, technical |

The access token and the ID token of your sign-in are kept only in the memory of the open page, never in a cookie or in browser storage: reloading or closing the page discards them, and the app gets new ones with the __Host-of_rt cookie.

## How to delete or block them

You can delete cookies and the data saved in the browser (localStorage and sessionStorage) at any time from your browser settings, and you can block them for the domains listed above only.
Closing the tab also deletes sessionStorage.
Your browser's help pages explain how.
If you delete or block them:

- without __Host-of_rt you do not stay signed in: you have to sign in again whenever you reload the page or open a new tab, and at the latest after 15 minutes;
- without the Amazon Cognito cookies or without openfatture.pkce you cannot complete the sign-in;
- without localStorage the language and theme you chose, including in the documentation, are not remembered, and the app does not restore your sign-in when you reload the page or open a new tab.

## Changes to this list

If we add a cookie or another item saved in browser storage, we update the list by publishing a new version of this notice.
A non-technical cookie or technology (for example for analytics or profiling) would require your prior consent: we would not use it before asking for and obtaining it.

## Controller and contacts

The controller is {{controller.name}}.
For questions about this notice you can write to {{controller.email}}.
How we process your personal data, and which rights you have, is explained in the [privacy notice](/privacy).
