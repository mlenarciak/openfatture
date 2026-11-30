import { defineCollection } from 'astro:content';
import { z } from 'astro/zod';
import { docsLoader } from '@astrojs/starlight/loaders';
import { docsSchema } from '@astrojs/starlight/schema';

/**
 * OpenFatture frontmatter on top of Starlight's (apps/docs/README.md). The parity rule itself
 * (a counterpart in the other locale, or `translation_pending` with an issue) is enforced by
 * `npm run docs:site`, which reads the sources and the build.
 */
const openfatture = z.object({
  /** This page stands in for a translation that is not written yet; requires `translation_issue`. */
  translation_pending: z.boolean().default(false),
  /** The GitHub issue that tracks the missing translation. */
  translation_issue: z.url().optional(),
  /** The repository file this page was moved from, for pages migrated as they were. */
  migrated_from: z.string().optional(),
});

export const collections = { docs: defineCollection({ loader: docsLoader(), schema: docsSchema({ extend: openfatture }) }) };
