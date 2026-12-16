// @ts-check
import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';
import { satteri } from '@astrojs/markdown-satteri';
import { codeListPages } from './src/code-lists.ts';
import docsMarkdown, { REPOSITORY_URL } from './src/docs-markdown.ts';

/**
 * Whether github.com/mlenarciak/openfatture is readable by the public. While it is private, the edit links, the
 * GitHub icon and every link into the repository would answer 404 to readers: they are left out (links become text).
 */
const REPOSITORY_PUBLIC = false;

// Served at https://openfatture.com/docs/ by its own CloudFront behaviours (infra/src/docs-site.ts).
// The build must stay self-contained: no third-party scripts, fonts or images, because the docs
// response-headers policy allows scripts only from 'self' and by the hashes in csp-hashes.json.
export default defineConfig({
  site: 'https://openfatture.com',
  base: '/docs',
  trailingSlash: 'ignore',
  build: { format: 'directory' },
  // Astro's default Markdown processor, plus the docs rules for links and tables (src/docs-markdown.ts).
  markdown: { processor: satteri({ hastPlugins: [docsMarkdown({ repositoryPublic: REPOSITORY_PUBLIC })] }) },
  vite: {
    // Component scripts ship as files, allowed by 'self'; only Starlight's few `is:inline` scripts need a hash. This
    // keeps the hash list short and stable across Astro and Vite upgrades (apps/docs/csp-hashes.json).
    build: { assetsInlineLimit: file => (file.endsWith('.js') ? false : undefined) },
    // A busy DOCS_PORT fails instead of moving to the next port, where the app's /docs proxy would not find it.
    server: { strictPort: true },
  },
  integrations: [
    // Problem type URLs belong to the HTTP contract. They are bilingual, without the locale
    // prefix Starlight requires for content pages. Register this namespace independently.
    {
      name: 'openfatture-problem-types',
      hooks: {
        'astro:config:setup'({ injectRoute }) {
          injectRoute({ pattern: '/errors/[code]', entrypoint: new URL('./src/layouts/Problem.astro', import.meta.url), prerender: true });
        },
      },
    },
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
      // The header's "Torna all'app" link, then the default social links.
      components: { SocialIcons: './src/components/SocialIcons.astro' },
      social: REPOSITORY_PUBLIC ? [{ icon: 'github', label: 'GitHub', href: REPOSITORY_URL }] : [],
      ...(REPOSITORY_PUBLIC ? { editLink: { baseUrl: `${REPOSITORY_URL}/edit/main/apps/docs/` } } : {}),
      sidebar: [
        { label: 'Guide', translations: { en: 'Guides' }, items: [{ autogenerate: { directory: 'guides' } }] },
        { label: 'API', items: [{ autogenerate: { directory: 'api' } }] },
        {
          label: 'Riferimento',
          translations: { en: 'Reference' },
          items: [
            { autogenerate: { directory: 'reference' } },
            // The generated code-list pages (src/pages/[locale]/reference/codes/[list].astro) are not content entries.
            {
              label: 'Tabelle dei codici',
              translations: { en: 'Code tables' },
              items: codeListPages.map(({ slug, list }) => ({ label: list.title.it, translations: { en: list.title.en }, link: `/reference/codes/${slug}/` })),
            },
          ],
        },
      ],
      credits: false,
      // The bilingual not-found page is src/pages/404.astro; the distribution serves it for any missing key.
      disable404Route: true,
    }),
  ],
});
