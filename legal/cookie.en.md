# Cookie notice

This notice explains which cookies and similar technologies OpenFatture uses and why.
It applies to the app [openfatture.com](https://openfatture.com), the API [api.openfatture.com](https://api.openfatture.com), the [documentation](/docs/en/) and the sign-in pages.

## What cookies and similar technologies are

Cookies are small text files that a website saves in your browser and that the browser sends back to the website with every later request.
Similar technologies, such as localStorage and sessionStorage, let a website save data in the browser: localStorage keeps it until it is deleted, sessionStorage until the browser tab is closed.

## Technical cookies only, no banner

OpenFatture uses only strictly necessary (technical) cookies and browser storage.
They let you sign in, keep you signed in, make the public demo work and remember the language and theme you choose, and the open sections of the documentation menu.
We use no analytics, profiling, advertising or third-party cookies, no tracking pixels and no social network widgets.
Technical cookies, and browser storage used for the same purposes, do not require your consent (art. 122(1) of d.lgs. 196/2003, the Italian Data Protection Code; Garante per la protezione dei dati personali, "Linee guida cookie e altri strumenti di tracciamento", 10 June 2021).
This is why we do not ask for your consent and show no cookie banner.

## List of cookies and data saved in the browser

This is the complete list.

| Name | Where (domain) | Purpose | Duration | Type |
| --- | --- | --- | --- | --- |
| Amazon Cognito sign-in cookies (names set by Amazon Cognito) | The Amazon Cognito sign-in pages (a subdomain of amazoncognito.com) | Complete the sign-in: session of the sign-in flow and protection against cross-site request forgery (CSRF) | Set by Amazon Cognito | Technical cookies |
| openfatture.session | openfatture.com | Holds the access token of your sign-in in this tab | Until you sign out or it expires; at most until the tab is closed | sessionStorage, technical |
| openfatture.pkce | openfatture.com | Verification code used during sign-in | Removed after sign-in; at most until the tab is closed | sessionStorage, technical |
| openfatture.locale | openfatture.com | Remembers the language you choose | Until you delete the site's data from your browser | localStorage, technical |
| openfatture.theme | openfatture.com | Remembers the light or dark theme you choose | Until you delete the site's data from your browser | localStorage, technical |
| openfatture.public-demo | openfatture.com | Shows that you are using the public demo | Until the tab is closed | sessionStorage, technical |
| openfatture.browser-demo.v1 | openfatture.com | Invented sample data of the public demo, which stay in the browser tab | Until the tab is closed | sessionStorage, technical |
| starlight-theme | openfatture.com/docs | Remembers the theme you choose in the documentation | Until you delete the site's data from your browser | localStorage, technical |
| sl-sidebar-state | openfatture.com/docs | Remembers which sections of the documentation menu are open | Until the tab is closed | sessionStorage, technical |

## How to delete or block them

You can delete cookies and the data saved in the browser (localStorage and sessionStorage) at any time from your browser settings, and you can block them for the domains listed above only.
Closing the tab also deletes sessionStorage.
Your browser's help pages explain how.
If you delete or block them:

- without openfatture.session you do not stay signed in: if you delete it, you have to sign in again;
- without the Amazon Cognito cookies or without openfatture.pkce you cannot complete the sign-in;
- without localStorage the language and theme you chose, including in the documentation, are not remembered.

## Changes to this list

If we add a cookie or another item saved in browser storage, we update the list by publishing a new version of this notice.
A non-technical cookie or technology (for example for analytics or profiling) would require your prior consent: we would not use it before asking for and obtaining it.

## Controller and contacts

The controller is {{controller.name}}.
For questions about this notice you can write to {{controller.email}}.
How we process your personal data, and which rights you have, is explained in the [privacy notice](/privacy).
