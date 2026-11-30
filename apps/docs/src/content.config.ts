import { defineCollection } from 'astro:content';
import { z } from 'astro/zod';
import { docsLoader, i18nLoader } from '@astrojs/starlight/loaders';
import { docsSchema, i18nSchema } from '@astrojs/starlight/schema';

/**
 * OpenFatture frontmatter on top of Starlight's (apps/docs/README.md). The parity rule (a counterpart in the other
 * locale, or `translation_pending` with an issue) and the fiscal-page rule (`last_reviewed` and `sources`) are
 * enforced by `npm run docs:site`, which reads the sources and the build.
 */
const openfatture = z.object({
  /** This page stands in for a translation that is not written yet; requires `translation_issue`. */
  translation_pending: z.boolean().default(false),
  /** The GitHub issue that tracks the missing translation. */
  translation_issue: z.url().optional(),
  /** The repository file this page was moved from, for pages migrated as they were. */
  migrated_from: z.string().optional(),
  /** The page states fiscal rules or official procedures; requires `last_reviewed` and `sources` (plan §6). */
  fiscal: z.boolean().default(false),
  /** When the fiscal content was last checked against its sources. */
  last_reviewed: z.coerce.date().optional(),
  /** The official sources the fiscal content was checked against. */
  sources: z.array(z.url()).optional(),
});

export const collections = {
  docs: defineCollection({ loader: docsLoader(), schema: docsSchema({ extend: openfatture }) }),
  // UI strings Starlight lacks in a locale (src/content/i18n/<lang>.json), such as the Italian search dialog.
  i18n: defineCollection({ loader: i18nLoader(), schema: i18nSchema() }),
};
