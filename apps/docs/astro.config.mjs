// @ts-check
import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';

// Served at https://openfatture.com/docs/ by its own CloudFront behaviour (infra/src/docs-site.ts).
// The build must stay self-contained: no third-party scripts, fonts or images, because the docs
// response-headers policy allows scripts only from 'self' and by the hashes in docs-csp.json.
export default defineConfig({
  site: 'https://openfatture.com',
  base: '/docs',
  trailingSlash: 'ignore',
  build: { format: 'directory' },
  integrations: [
    starlight({
      title: 'OpenFatture',
      description: 'Fatturazione elettronica italiana open source e API-first / Open-source, API-first Italian e-invoicing',
      favicon: '/favicon.svg',
      customCss: ['./src/styles/docs.css'],
      // Long lines wrap instead of scrolling: Expressive Code makes a scrolling block focusable only when its box
      // resizes, which misses blocks that overflow once fonts load (axe "scrollable-region-focusable").
      expressiveCode: { defaultProps: { wrap: true } },
      // /docs/ itself redirects by Accept-Language at the edge (infra/src/spa-router.ts).
      defaultLocale: 'it',
      locales: {
        it: { label: 'Italiano', lang: 'it' },
        en: { label: 'English', lang: 'en' },
      },
      social: [{ icon: 'github', label: 'GitHub', href: 'https://github.com/mlenarciak/openfatture' }],
      editLink: { baseUrl: 'https://github.com/mlenarciak/openfatture/edit/main/apps/docs/' },
      sidebar: [
        { label: 'Guide', translations: { en: 'Guides' }, items: [{ autogenerate: { directory: 'guides' } }] },
        { label: 'Riferimento', translations: { en: 'Reference' }, items: [{ autogenerate: { directory: 'reference' } }] },
      ],
      credits: false,
      // S3 behind origin access control answers 403 for a missing key, so a 404 page would never be served.
      disable404Route: true,
    }),
  ],
});
